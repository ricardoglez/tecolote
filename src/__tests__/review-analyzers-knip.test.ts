import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChangedFileStatus,
  CoverageStatus,
  PolicyStatus,
  SymbolsProvider,
} from '../types/review.types.js';
import type { ChangedFile, LineRange, ReviewPolicy } from '../types/review.types.js';
import { createKnipAdapter, KNIP_ID } from '../review/analyzers/knip.js';
import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from '../review/analyzers/types.js';

const VERSION_RESULT: AnalyzerCommandResult = {
  status: 'ran',
  exitCode: 0,
  stdout: '5.5.1\n',
  stderr: '',
};

function makePolicy(): ReviewPolicy {
  return {
    status: PolicyStatus.Valid,
    symbols: SymbolsProvider.None,
    checks: [],
    rules: [],
    limits: { max_files: 80, max_diff_lines: 3000 },
  };
}

function makeCtx(overrides: Partial<AnalyzerContext> = {}): AnalyzerContext {
  return {
    headDir: '/worktree',
    changedFiles: [],
    policy: makePolicy(),
    runChecks: true,
    ...overrides,
  };
}

function makeFile(path: string, ranges: LineRange[]): ChangedFile {
  return {
    path,
    status: ChangedFileStatus.Modified,
    additions: 1,
    deletions: 1,
    language: 'typescript',
    binary: false,
    hunks: [],
    changed_line_ranges: { new: ranges, old: [] },
  };
}

function runnerFor(main: AnalyzerCommandResult): AnalyzerCommandRunner {
  return vi.fn(async (bin: string, args: string[]) => {
    if (args[0] === '--version') {
      return VERSION_RESULT;
    }
    return main;
  }) as unknown as AnalyzerCommandRunner;
}

describe('knip adapter', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-knip-'));
    await writeFile(join(headDir, 'knip.json'), '{}', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('parsea files/issues y normaliza rule_id, line, severity, exit_code y fingerprint', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 2,
      stdout: JSON.stringify({
        files: ['src/dead.ts'],
        issues: [
          {
            file: 'src/app.ts',
            exports: ['unusedExport', { name: 'other', line: 2 }],
            types: ['UnusedType'],
            dependencies: ['left-pad'],
            unlisted: ['lodash'],
          },
        ],
      }),
      stderr: '',
    };

    const adapter = createKnipAdapter();
    const result = await adapter.run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [
          makeFile('src/dead.ts', [{ start: 1, end: 1 }]),
          makeFile('src/app.ts', [{ start: 1, end: 3 }]),
        ],
      }),
    );

    expect(result.coverage).toEqual({
      tool: KNIP_ID,
      status: CoverageStatus.Ran,
      version: '5.5.1',
      reason: 'changed_lines_only',
    });

    const byPath = result.diagnostics.map((d) => `${d.path}:${d.line}:${d.rule_id}:${d.message}`);
    expect(byPath).toEqual([
      'src/dead.ts:1:knip/file:Unused file: src/dead.ts',
      'src/app.ts:1:knip/export:Unused export: unusedExport',
      'src/app.ts:2:knip/export:Unused export: other',
      'src/app.ts:1:knip/export:Unused export: UnusedType',
      'src/app.ts:1:knip/dependency:Unused dependency: left-pad',
      'src/app.ts:1:knip/dependency:Unlisted dependency: lodash',
    ]);

    for (const diagnostic of result.diagnostics) {
      expect(diagnostic).toMatchObject({ tool: KNIP_ID, severity: 'warning', exit_code: 2 });
      expect(diagnostic).not.toHaveProperty('end_line');
      expect(diagnostic.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('produce fingerprints SHA-256 estables entre corridas', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 2,
      stdout: JSON.stringify({
        files: ['src/dead.ts'],
        issues: [{ file: 'src/app.ts', exports: ['unusedExport'] }],
      }),
      stderr: '',
    };
    const ctx = {
      changedFiles: [
        makeFile('src/dead.ts', [{ start: 1, end: 1 }]),
        makeFile('src/app.ts', [{ start: 1, end: 3 }]),
      ],
    };

    const a = await createKnipAdapter().run(
      makeCtx({ headDir, ...ctx, runner: runnerFor(main) }),
    );
    const b = await createKnipAdapter().run(
      makeCtx({ headDir, ...ctx, runner: runnerFor(main) }),
    );

    expect(a.diagnostics.map((d) => d.fingerprint)).toEqual(
      b.diagnostics.map((d) => d.fingerprint),
    );
    expect(a.diagnostics[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('excluye diagnóstico fuera de rango y de archivo no cambiado', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify({
        issues: [
          { file: 'src/app.ts', exports: [{ name: 'inRange', line: 2 }] },
          { file: 'src/app.ts', exports: [{ name: 'outOfRange', line: 9 }] },
          { file: 'src/other.ts', exports: ['notChanged'] },
          { exports: ['noFile'] },
        ],
      }),
      stderr: '',
    };

    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 3 }])],
      }),
    );

    expect(result.diagnostics.map((d) => `${d.path}:${d.line}:${d.message}`)).toEqual([
      'src/app.ts:2:Unused export: inRange',
    ]);
  });

  it('salida vacía o {} ⇒ ran sin diagnostics', async () => {
    for (const stdout of ['', '{}']) {
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout, stderr: '' });
      const result = await createKnipAdapter().run(
        makeCtx({
          headDir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage.status).toBe(CoverageStatus.Ran);
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('JSON inválido ⇒ parse_failed sin diagnostics sin lanzar (ARQ-12)', async () => {
    const runner = runnerFor({
      status: 'ran',
      exitCode: 1,
      stdout: '{not valid json',
      stderr: '',
    });
    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage.status).toBe(CoverageStatus.ParseFailed);
    expect(result.diagnostics).toEqual([]);
  });

  it('repo sin config ⇒ skipped no knip config y runner no llamado', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'tecolote-knip-noconfig-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createKnipAdapter().run(
        makeCtx({
          headDir: empty,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: KNIP_ID,
        status: CoverageStatus.Skipped,
        reason: 'no knip config',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('run_checks false ⇒ skipped run_checks disabled, runner no llamado', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner,
        runChecks: false,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage).toEqual({
      tool: KNIP_ID,
      status: CoverageStatus.Skipped,
      reason: 'run_checks disabled',
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('binario ausente ⇒ unavailable con razón', async () => {
    const runner = vi.fn(async () => ({
      status: 'unavailable',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'knip unavailable: ENOENT',
    })) as unknown as AnalyzerCommandRunner;

    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: KNIP_ID,
      status: CoverageStatus.Unavailable,
      reason: 'knip unavailable: ENOENT',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('timeout ⇒ timed_out con versión y razón', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return {
        status: 'timed_out',
        exitCode: null,
        stdout: '',
        stderr: '',
        reason: 'timed out after 60s',
      };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: KNIP_ID,
      status: CoverageStatus.TimedOut,
      version: '5.5.1',
      reason: 'timed out after 60s',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('available declara skipped sin config y unavailable si falta el binario', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'tecolote-knip-avail-'));
    try {
      const noConfig = await createKnipAdapter().available(makeCtx({ headDir: empty }));
      expect(noConfig).toEqual({
        available: false,
        status: CoverageStatus.Skipped,
        version: null,
        reason: 'no knip config',
      });

      const unavailable = await createKnipAdapter().available(
        makeCtx({
          headDir,
          runner: vi.fn(async () => ({
            status: 'unavailable',
            exitCode: null,
            stdout: '',
            stderr: '',
            reason: 'knip unavailable: ENOENT',
          })) as unknown as AnalyzerCommandRunner,
        }),
      );
      expect(unavailable).toEqual({
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: 'knip unavailable: ENOENT',
      });
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('knip/file sin línea ancla a la primera línea cambiada', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify({ files: ['src/dead.ts'] }),
      stderr: '',
    };

    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/dead.ts', [{ start: 4, end: 4 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'knip/file',
      path: 'src/dead.ts',
      line: 4,
    });
  });

  it('knip/file de archivo no cambiado queda excluido', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify({ files: ['src/other.ts'] }),
      stderr: '',
    };

    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/dead.ts', [{ start: 4, end: 4 }])],
      }),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('issue export sin línea ancla a la primera línea cambiada', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify({ issues: [{ file: 'src/app.ts', exports: ['unusedExport'] }] }),
      stderr: '',
    };

    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/app.ts', [{ start: 7, end: 8 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'knip/export',
      path: 'src/app.ts',
      line: 7,
    });
  });

  it('config JS ejecutable (knip.js) no se detecta', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-knip-js-'));
    try {
      await writeFile(join(dir, 'knip.js'), 'export default {};\n', 'utf8');
      const adapter = createKnipAdapter();
      const ctx = makeCtx({ headDir: dir, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] });

      expect(await adapter.configured?.(ctx)).toBe(false);

      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await adapter.run(makeCtx({ ...ctx, runner }));
      expect(result.coverage).toEqual({
        tool: KNIP_ID,
        status: CoverageStatus.Skipped,
        reason: 'no knip config',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json sin node_modules ⇒ unavailable dependencies not installed, runner no llamado', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-knip-nomod-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await writeFile(join(dir, 'knip.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createKnipAdapter();
      const ctx = makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] });

      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: 'dependencies not installed in isolated worktree',
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: KNIP_ID,
        status: CoverageStatus.Unavailable,
        reason: 'dependencies not installed in isolated worktree',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('knip.json + knip.ts coexistente ⇒ skipped executable knip config sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-knip-both-'));
    try {
      await writeFile(join(dir, 'knip.json'), '{}\n', 'utf8');
      await writeFile(join(dir, 'knip.ts'), 'export default {};\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createKnipAdapter();
      const ctx = makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] });

      expect(await adapter.configured?.(ctx)).toBe(true);
      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Skipped,
        version: null,
        reason: 'executable knip config is not allowed',
      });
      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: KNIP_ID,
        status: CoverageStatus.Skipped,
        reason: 'executable knip config is not allowed',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('pasa --config <configRel> al ejecutar knip con config de datos', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-knip-config-'));
    try {
      await writeFile(join(dir, 'knip.json'), '{}\n', 'utf8');
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '{}', stderr: '' });
      await createKnipAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(runner).toHaveBeenCalledWith(
        'knip',
        ['--config', 'knip.json', '--reporter', 'json', '--no-progress'],
        { cwd: dir, timeoutMs: 60_000 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json con node_modules ⇒ ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-knip-nm-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      await writeFile(join(dir, 'knip.json'), '{}\n', 'utf8');
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '{}', stderr: '' });
      const result = await createKnipAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage.status).toBe(CoverageStatus.Ran);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('knip adapter: salida malformada ⇒ parse_failed (ARQ-12)', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-knip-pf-'));
    await writeFile(join(headDir, 'knip.json'), '{}', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('stdout truncado o no-JSON ⇒ parse_failed, nunca ran con cero diagnósticos', async () => {
    const adapter = createKnipAdapter();
    for (const stdout of ['{"files":["src/','boom','[]']) {
      const result = await adapter.run(
        makeCtx({
          headDir,
          runner: runnerFor({ status: 'ran', exitCode: 2, stdout, stderr: '' }),
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: KNIP_ID,
        status: CoverageStatus.ParseFailed,
        version: '5.5.1',
        reason: 'knip output is not valid JSON',
      });
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('stdout vacío con exit ≠ 0 ⇒ parse_failed (knip/murció antes de imprimir el JSON)', async () => {
    const result = await createKnipAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor({ status: 'ran', exitCode: 2, stdout: '', stderr: 'boom' }),
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage.status).toBe(CoverageStatus.ParseFailed);
    expect(result.diagnostics).toEqual([]);
  });
});
