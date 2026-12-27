import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assembleReviewPack, buildReviewPack } from '../review/pack.js';
import {
  ChangedFileStatus,
  CiState,
  CommandStatus,
  CoverageStatus,
  DiagnosticSeverity,
  PackVersion,
  PolicyStatus,
  SymbolsProvider,
  SymbolsStatus,
  type ChangedFile,
  type Diagnostic,
  type ReviewCi,
  type ReviewPolicy,
  type ReviewSpecs,
} from '../types/review.types.js';

const execFileAsync = promisify(execFile);

function run(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

function makeFile(path: string, additions: number, deletions: number): ChangedFile {
  return {
    path,
    status: ChangedFileStatus.Modified,
    additions,
    deletions,
    language: 'typescript',
    binary: false,
    hunks: [],
    changed_line_ranges: { new: [], old: [] },
  };
}

function makeDiagnostic(path: string, line: number, tool: string): Diagnostic {
  return {
    tool,
    rule_id: 'R1',
    path,
    line,
    severity: DiagnosticSeverity.Warning,
    message: 'msg',
    fingerprint: 'f'.repeat(64),
    exit_code: 0,
  };
}

const policy: ReviewPolicy = {
  status: PolicyStatus.Valid,
  symbols: SymbolsProvider.None,
  checks: [],
  rules: [],
  limits: { max_files: 80, max_diff_lines: 3000 },
};

const specs: ReviewSpecs = {
  has_openspec: false,
  status: CommandStatus.Skipped,
  requirements: [],
  validation: { status: CommandStatus.Skipped, exit_code: null, stdout: '', stderr: '' },
};

const ci: ReviewCi = { state: CiState.NoChecks, total_count: 0, statuses: [] };

function baseInput(overrides: Partial<Parameters<typeof assembleReviewPack>[0]> = {}) {
  return {
    repo: 'octo/test-repo',
    prNumber: 7,
    baseSha: 'b'.repeat(40),
    headSha: 'h'.repeat(40),
    mergeBase: 'b'.repeat(40),
    changedFiles: [makeFile('src/a.ts', 1, 1)],
    specs,
    ci,
    policy,
    ...overrides,
  };
}

describe('assembleReviewPack', () => {
  it('ensambla el pack completo con todos los campos', () => {
    const pack = assembleReviewPack(baseInput());

    expect(pack.schema_version).toBe(1);
    expect(pack.pack_version).toBe(PackVersion.V1);
    expect(pack.repo).toBe('octo/test-repo');
    expect(pack.pr_number).toBe(7);
    expect(pack.base_sha).toBe('b'.repeat(40));
    expect(pack.head_sha).toBe('h'.repeat(40));
    expect(pack.merge_base).toBe('b'.repeat(40));
    expect(pack.changed_files).toHaveLength(1);
    expect(pack.specs).toEqual(specs);
    expect(pack.ci).toEqual(ci);
    expect(pack.policy).toEqual(policy);
    expect(pack.limits).toEqual({ max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] });
    expect(pack.coverage).toEqual({ analyzers: [] });
    expect(pack.diagnostics).toEqual([]);
    expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
    // Sin metadata volátil en el resultado.
    expect(pack).not.toHaveProperty('generated_at');
    expect(pack).not.toHaveProperty('worktree_path');
  });

  it('aplica el truncado con policy.limits y lista omitidos', () => {
    const pack = assembleReviewPack(
      baseInput({
        changedFiles: [makeFile('b.ts', 1, 1), makeFile('a.ts', 1, 1), makeFile('c.ts', 1, 1)],
        policy: { ...policy, limits: { max_files: 2, max_diff_lines: 100 } },
      }),
    );

    expect(pack.changed_files.map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
    expect(pack.limits).toEqual({ max_files: 2, max_diff_lines: 100, truncated: true, omitted: ['c.ts'] });
  });

  it('symbols none ⇒ skipped con provider none', () => {
    const pack = assembleReviewPack(baseInput({ policy }));
    expect(pack.symbols).toEqual({
      status: SymbolsStatus.Skipped,
      provider: SymbolsProvider.None,
      confidence: null,
      reason: null,
    });
  });

  it('symbols codegraph sin sección calculada ⇒ unavailable con razón de sección faltante', () => {
    const pack = assembleReviewPack(
      baseInput({ policy: { ...policy, symbols: SymbolsProvider.Codegraph } }),
    );
    expect(pack.symbols.status).toBe(SymbolsStatus.Unavailable);
    expect(pack.symbols.provider).toBe(SymbolsProvider.Codegraph);
    expect(pack.symbols.reason).toContain('symbols not computed');
  });

  it('produce el mismo hash para la misma entrada', () => {
    const a = assembleReviewPack(baseInput());
    const b = assembleReviewPack(baseInput());
    expect(a.pack_hash).toBe(b.pack_hash);
  });

  it('aplica orden canónico a coverage y diagnostics pasados desordenados', () => {
    const pack = assembleReviewPack(
      baseInput({
        changedFiles: [makeFile('a.ts', 1, 1), makeFile('b.ts', 1, 1)],
        coverage: {
          analyzers: [
            { tool: 'zzz', status: CoverageStatus.Ran },
            { tool: 'aaa', status: CoverageStatus.Unavailable, reason: 'x' },
          ],
        },
        diagnostics: [
          makeDiagnostic('b.ts', 2, 'tool-b'),
          makeDiagnostic('a.ts', 1, 'tool-a'),
          makeDiagnostic('a.ts', 1, 'tool-a'), // duplicado exacto
        ],
      }),
    );

    expect(pack.coverage.analyzers.map((a) => a.tool)).toEqual(['aaa', 'zzz']);
    expect(pack.diagnostics.map((d) => `${d.path}:${d.line}`)).toEqual(['a.ts:1', 'b.ts:2']);
  });
});

describe('buildReviewPack', () => {
  let fixture: { dir: string; baseSha: string; headSha: string };
  let tmpRoot: string;
  let previousTmpdir: string | undefined;

  beforeAll(async () => {
    previousTmpdir = process.env.TMPDIR;
    tmpRoot = await mkdtemp(join(tmpdir(), 'tecolote-tmp-'));
    process.env.TMPDIR = tmpRoot;

    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-'));
    await run(['init', '--quiet'], dir);
    await run(['config', 'user.email', 'test@example.com'], dir);
    await run(['config', 'user.name', 'Test'], dir);

    await writeFile(
      join(dir, '.tecolote.yaml'),
      ['version: 1', 'symbols: none', 'limits:', '  max_files: 10', '  max_diff_lines: 1000', ''].join('\n'),
      'utf8',
    );
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
    await run(['add', '.', ':!node_modules'], dir);
    await run(['commit', '--quiet', '-m', 'base'], dir);
    const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 2;\n', 'utf8');
    await run(['add', 'src/app.ts'], dir);
    await run(['commit', '--quiet', '-m', 'head'], dir);
    const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    fixture = { dir, baseSha, headSha };
  });

  afterAll(async () => {
    if (fixture?.dir) {
      await rm(fixture.dir, { recursive: true, force: true });
    }
    if (tmpRoot) {
      await rm(tmpRoot, { recursive: true, force: true });
    }
    if (previousTmpdir === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = previousTmpdir;
    }
  });

  async function listScratchDirs(): Promise<string[]> {
    const entries = await readdir(tmpdir());
    return entries.filter((e) => e.startsWith('tecolote-review-'));
  }

  it('construye el pack desde un worktree aislado y limpia al terminar', async () => {
    const before = await listScratchDirs();

    const pack = await buildReviewPack({
      source: fixture.dir,
      repo: 'octo/test-repo',
      prNumber: 7,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
    });

    expect(pack.repo).toBe('octo/test-repo');
    expect(pack.pr_number).toBe(7);
    expect(pack.head_sha).toBe(fixture.headSha);
    expect(pack.merge_base).toBe(fixture.baseSha);
    expect(pack.changed_files.map((f) => f.path)).toEqual(['src/app.ts']);
    expect(pack.changed_files[0].additions).toBe(1);
    expect(pack.changed_files[0].deletions).toBe(1);
    expect(pack.policy.status).toBe(PolicyStatus.Valid);
    expect(pack.policy.symbols).toBe(SymbolsProvider.None);
    expect(pack.specs.has_openspec).toBe(false);
    expect(pack.symbols.status).toBe(SymbolsStatus.Skipped);
    expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
    // El pack construido no lleva metadata volátil muerta.
    expect(pack).not.toHaveProperty('generated_at');
    expect(pack).not.toHaveProperty('worktree_path');

    expect(await listScratchDirs()).toEqual(before);
  });
});

describe('buildReviewPack analyzers integration', () => {
  let fixture: { dir: string; baseSha: string; headSha: string };
  let tmpRoot: string;
  let previousTmpdir: string | undefined;

  beforeAll(async () => {
    previousTmpdir = process.env.TMPDIR;
    tmpRoot = await mkdtemp(join(tmpdir(), 'tecolote-tmp-'));
    process.env.TMPDIR = tmpRoot;

    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-an-'));
    await run(['init', '--quiet'], dir);
    await run(['config', 'user.email', 'test@example.com'], dir);
    await run(['config', 'user.name', 'Test'], dir);

    await writeFile(join(dir, 'tsconfig.json'), '{}', 'utf8');
    await writeFile(
      join(dir, '.tecolote.yaml'),
      [
        'version: 1',
        'symbols: none',
        'checks:',
        '  - id: typecheck',
        '    run: tsc --noEmit',
        '',
      ].join('\n'),
      'utf8',
    );
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
    await run(['add', '.'], dir);
    await run(['commit', '--quiet', '-m', 'base'], dir);
    const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 2;\n', 'utf8');
    await run(['add', 'src/app.ts'], dir);
    await run(['commit', '--quiet', '-m', 'head'], dir);
    const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    fixture = { dir, baseSha, headSha };
  });

  afterAll(async () => {
    if (fixture?.dir) {
      await rm(fixture.dir, { recursive: true, force: true });
    }
    if (tmpRoot) {
      await rm(tmpRoot, { recursive: true, force: true });
    }
    if (previousTmpdir === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = previousTmpdir;
    }
  });

  it('con runChecks false registra analyzers skipped sin ejecutar binarios', async () => {
    const pack = await buildReviewPack({
      source: fixture.dir,
      repo: 'octo/test-repo',
      prNumber: 7,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
    });

    expect(pack.coverage.analyzers).toEqual([
      { tool: 'tsc', status: CoverageStatus.Skipped, reason: 'run_checks disabled' },
      { tool: 'typecheck', status: CoverageStatus.Skipped, reason: 'run_checks disabled' },
    ]);
    expect(pack.diagnostics).toEqual([]);
  });
});

describe('buildReviewPack analyzers dependencies missing', () => {
  let fixture: { dir: string; baseSha: string; headSha: string };
  let tmpRoot: string;
  let previousTmpdir: string | undefined;

  beforeAll(async () => {
    previousTmpdir = process.env.TMPDIR;
    tmpRoot = await mkdtemp(join(tmpdir(), 'tecolote-tmp-'));
    process.env.TMPDIR = tmpRoot;

    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-nm-'));
    await run(['init', '--quiet'], dir);
    await run(['config', 'user.email', 'test@example.com'], dir);
    await run(['config', 'user.name', 'Test'], dir);

    // `package.json` y `tsconfig.json` commiteados pero sin `node_modules`:
    // el worktree aislado tendrá deps de proyecto declaradas pero no instaladas.
    await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
    await writeFile(join(dir, 'tsconfig.json'), '{}', 'utf8');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
    await run(['add', '.'], dir);
    await run(['commit', '--quiet', '-m', 'base'], dir);
    const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 2;\n', 'utf8');
    await run(['add', 'src/app.ts'], dir);
    await run(['commit', '--quiet', '-m', 'head'], dir);
    const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    fixture = { dir, baseSha, headSha };
  });

  afterAll(async () => {
    if (fixture?.dir) {
      await rm(fixture.dir, { recursive: true, force: true });
    }
    if (tmpRoot) {
      await rm(tmpRoot, { recursive: true, force: true });
    }
    if (previousTmpdir === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = previousTmpdir;
    }
  });

  it('con runChecks true y package.json sin node_modules marca tsc unavailable sin ejecutar binario', async () => {
    const pack = await buildReviewPack({
      source: fixture.dir,
      repo: 'octo/test-repo',
      prNumber: 7,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
      runChecks: true,
    });

    expect(pack.coverage.analyzers).toEqual([
      {
        tool: 'tsc',
        status: CoverageStatus.Unavailable,
        reason: 'dependencies not installed in isolated worktree',
      },
    ]);
    expect(pack.diagnostics).toEqual([]);
  });
});

describe('buildReviewPack v2: hashes de contenido y policy.source_sha256 (1.3)', () => {
  let fixture: { dir: string; baseSha: string; headSha: string };
  let tmpRoot: string;
  let previousTmpdir: string | undefined;

  const baseApp = 'export const x = 1;\n';
  const headApp = 'export const x = 2;\n';
  const goneContent = 'export const gone = true;\n';
  const newContent = 'export const fresh = 1;\n';
  const policyRaw = [
    'version: 1',
    'symbols: none',
    'limits:',
    '  max_files: 10',
    '  max_diff_lines: 1000',
    '',
  ].join('\n');

  const sha256 = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

  beforeAll(async () => {
    previousTmpdir = process.env.TMPDIR;
    tmpRoot = await mkdtemp(join(tmpdir(), 'tecolote-tmp-'));
    process.env.TMPDIR = tmpRoot;

    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-v2-'));
    await run(['init', '--quiet'], dir);
    await run(['config', 'user.email', 'test@example.com'], dir);
    await run(['config', 'user.name', 'Test'], dir);

    await writeFile(join(dir, '.tecolote.yaml'), policyRaw, 'utf8');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'app.ts'), baseApp, 'utf8');
    await writeFile(join(dir, 'src', 'gone.ts'), goneContent, 'utf8');
    await run(['add', '.'], dir);
    await run(['commit', '--quiet', '-m', 'base'], dir);
    const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    await writeFile(join(dir, 'src', 'app.ts'), headApp, 'utf8');
    await rm(join(dir, 'src', 'gone.ts'));
    await writeFile(join(dir, 'src', 'new.ts'), newContent, 'utf8');
    await run(['add', '-A'], dir);
    await run(['commit', '--quiet', '-m', 'head'], dir);
    const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

    fixture = { dir, baseSha, headSha };
  });

  afterAll(async () => {
    if (fixture?.dir) {
      await rm(fixture.dir, { recursive: true, force: true });
    }
    if (tmpRoot) {
      await rm(tmpRoot, { recursive: true, force: true });
    }
    if (previousTmpdir === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = previousTmpdir;
    }
  });

  it('un modificado, un borrado y un nuevo traen SHA-256 del contenido por lado (null donde no existe)', async () => {
    const pack = await buildReviewPack({
      source: fixture.dir,
      repo: 'octo/test-repo',
      prNumber: 7,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
      packVersion: PackVersion.V2,
    });

    const byPath = new Map(pack.changed_files.map((file) => [file.path, file]));

    expect(pack.pack_version).toBe(PackVersion.V2);
    expect(pack).not.toHaveProperty('pack_hash');

    expect(byPath.get('src/app.ts')).toMatchObject({
      status: ChangedFileStatus.Modified,
      head_content_sha256: sha256(headApp),
      merge_base_content_sha256: sha256(baseApp),
    });
    expect(byPath.get('src/gone.ts')).toMatchObject({
      status: ChangedFileStatus.Deleted,
      head_content_sha256: null,
      merge_base_content_sha256: sha256(goneContent),
    });
    expect(byPath.get('src/new.ts')).toMatchObject({
      status: ChangedFileStatus.Added,
      head_content_sha256: sha256(newContent),
      merge_base_content_sha256: null,
    });
  });

  it('policy.source_sha256 es el SHA-256 de los bytes crudos del .tecolote.yaml', async () => {
    const pack = await buildReviewPack({
      source: fixture.dir,
      repo: 'octo/test-repo',
      prNumber: 7,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
      packVersion: PackVersion.V2,
    });

    expect(pack.policy.status).toBe(PolicyStatus.Valid);
    expect(pack.policy.source_sha256).toBe(sha256(policyRaw));
  });

  it('un typechange archivo → directorio: el lado tree da head_content_sha256 null y no aborta el pack v2', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-tree-'));
    try {
      await run(['init', '--quiet'], dir);
      await run(['config', 'user.email', 'test@example.com'], dir);
      await run(['config', 'user.name', 'Test'], dir);
      await mkdir(join(dir, 'src'), { recursive: true });
      await mkdir(join(dir, 'vendor'), { recursive: true });
      await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
      await writeFile(join(dir, 'vendor', 'dir'), 'soy archivo\n', 'utf8');
      await run(['add', '.'], dir);
      await run(['commit', '--quiet', '-m', 'base'], dir);
      const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

      await rm(join(dir, 'vendor', 'dir'));
      await mkdir(join(dir, 'vendor', 'dir'), { recursive: true });
      await writeFile(join(dir, 'vendor', 'dir', 'inner.txt'), 'adentro\n', 'utf8');
      await run(['add', '-A'], dir);
      await run(['commit', '--quiet', '-m', 'head con dir'], dir);
      const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

      const pack = await buildReviewPack({
        source: dir,
        repo: 'octo/test-repo',
        prNumber: 7,
        baseSha,
        headSha,
        ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
        packVersion: PackVersion.V2,
      });

      expect(pack.changed_files.map((f) => f.path)).toEqual([
        'vendor/dir',
        'vendor/dir/inner.txt',
      ]);
      // `vendor/dir` es blob en el merge-base y tree en el head.
      expect(pack.changed_files.find((f) => f.path === 'vendor/dir')).toMatchObject({
        head_content_sha256: null,
        merge_base_content_sha256: sha256('soy archivo\n'),
      });
      // El hijo es nuevo: no existe en el merge-base.
      expect(pack.changed_files.find((f) => f.path === 'vendor/dir/inner.txt')).toMatchObject({
        head_content_sha256: sha256('adentro\n'),
        merge_base_content_sha256: null,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('un gitlink (submódulo) no es blob: hashes null y no aborta el pack v2', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-gitlink-'));
    try {
      await run(['init', '--quiet'], dir);
      await run(['config', 'user.email', 'test@example.com'], dir);
      await run(['config', 'user.name', 'Test'], dir);
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
      await run(['add', '.'], dir);
      await run(['commit', '--quiet', '-m', 'base'], dir);
      const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

      await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 2;\n', 'utf8');
      await run(['add', 'src/app.ts'], dir);
      await run(['update-index', '--add', '--cacheinfo', `160000,${baseSha},vendor/sub`], dir);
      await run(['commit', '--quiet', '-m', 'head con gitlink'], dir);
      const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

      const pack = await buildReviewPack({
        source: dir,
        repo: 'octo/test-repo',
        prNumber: 7,
        baseSha,
        headSha,
        ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
        packVersion: PackVersion.V2,
      });

      expect(pack.changed_files.map((f) => f.path)).toEqual(['src/app.ts', 'vendor/sub']);
      expect(pack.changed_files.find((f) => f.path === 'vendor/sub')).toMatchObject({
        head_content_sha256: null,
        merge_base_content_sha256: null,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('v1 del mismo fixture no lleva hashes de contenido ni source_sha256 y conserva pack_hash', async () => {
    const pack = await buildReviewPack({
      source: fixture.dir,
      repo: 'octo/test-repo',
      prNumber: 7,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
      ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
    });

    expect(pack.pack_version).toBe(PackVersion.V1);
    expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pack.changed_files[0]).not.toHaveProperty('head_content_sha256');
    expect(pack.changed_files[0]).not.toHaveProperty('merge_base_content_sha256');
    expect(pack.policy).not.toHaveProperty('source_sha256');
  });
});
