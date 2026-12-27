import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChangedFileStatus,
  CoverageStatus,
  PolicyStatus,
  SymbolsProvider,
} from '../types/review.types.js';
import type { ChangedFile, LineRange, ReviewPolicy } from '../types/review.types.js';
import { createEslintAdapter, ESLINT_ID } from '../review/analyzers/eslint.js';
import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from '../review/analyzers/types.js';

const VERSION_RESULT: AnalyzerCommandResult = {
  status: 'ran',
  exitCode: 0,
  stdout: 'v9.10.0\n',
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

function makeFile(
  path: string,
  ranges: LineRange[],
  opts: Partial<ChangedFile> = {},
): ChangedFile {
  return {
    path,
    status: ChangedFileStatus.Modified,
    additions: 1,
    deletions: 1,
    language: 'typescript',
    binary: false,
    hunks: [],
    changed_line_ranges: { new: ranges, old: [] },
    ...opts,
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

describe('eslint adapter', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-'));
    await writeFile(join(headDir, '.eslintrc.json'), '{}\n', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('parsea error/warning/parse-error, mapea severidad, end_line y filtra líneas/archivos', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify([
        {
          filePath: 'src/app.ts',
          messages: [
            { ruleId: 'no-unused-vars', severity: 2, message: '  unused  ', line: 2, endLine: 3 },
            { ruleId: 'semi', severity: 1, message: 'missing semi', line: 3 },
            { ruleId: null, severity: 2, message: 'parse error', line: 4 },
            { ruleId: 'no-console', severity: 1, message: 'out of range', line: 9 },
          ],
        },
        {
          filePath: 'src/other.ts',
          messages: [{ ruleId: 'no-console', severity: 1, message: 'not changed', line: 1 }],
        },
      ]),
      stderr: '',
    };

    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 4 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: ESLINT_ID,
      status: CoverageStatus.Ran,
      version: 'v9.10.0',
      reason: 'changed_lines_only',
    });

    expect(result.diagnostics).toHaveLength(3);

    const [error, warning, parseError] = result.diagnostics;
    expect(error).toMatchObject({
      tool: ESLINT_ID,
      rule_id: 'no-unused-vars',
      path: 'src/app.ts',
      line: 2,
      end_line: 3,
      severity: 'error',
      message: 'unused',
      exit_code: 1,
    });
    expect(error.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    expect(warning).toMatchObject({
      rule_id: 'semi',
      path: 'src/app.ts',
      line: 3,
      severity: 'warning',
      message: 'missing semi',
    });
    expect(warning).not.toHaveProperty('end_line');

    expect(parseError).toMatchObject({
      rule_id: 'eslint/parse-error',
      path: 'src/app.ts',
      line: 4,
      severity: 'error',
      message: 'parse error',
    });

    expect(result.diagnostics.map((d) => d.path)).toEqual([
      'src/app.ts',
      'src/app.ts',
      'src/app.ts',
    ]);
  });

  it('ejecuta eslint --format json <archivos aplicables> y excluye deleted/binarios', async () => {
    const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
    await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [
          makeFile('src/keep.ts', [{ start: 1, end: 1 }]),
          makeFile('src/gone.ts', [], { status: ChangedFileStatus.Deleted }),
          makeFile('img.png', [], { binary: true, language: null }),
          makeFile('README.md', [{ start: 1, end: 1 }], { language: 'markdown' }),
        ],
      }),
    );

    expect(runner).toHaveBeenCalledWith(
      'eslint',
      ['--no-eslintrc', '--config', '.eslintrc.json', '--format', 'json', 'src/keep.ts'],
      { cwd: headDir, timeoutMs: 60_000 },
    );
  });

  it('changed files sin extensiones aplicables ⇒ ran no changed files sin ejecutar runner (ni version)', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('README.md', [{ start: 1, end: 1 }], { language: 'markdown' })],
      }),
    );

    expect(result.coverage).toEqual({
      tool: ESLINT_ID,
      status: CoverageStatus.Ran,
      reason: 'no changed files',
    });
    expect(result.diagnostics).toEqual([]);
    expect(runner).not.toHaveBeenCalled();
  });

  it('severidad desconocida (no numérica) cae en warning', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify([
        {
          filePath: 'src/app.ts',
          messages: [{ ruleId: 'weird', severity: 'critical', message: 'weird severity', line: 1 }],
        },
      ]),
      stderr: '',
    };

    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].severity).toBe('warning');
  });

  it('produce fingerprints estables entre corridas', async () => {    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify([
        {
          filePath: 'src/app.ts',
          messages: [{ ruleId: 'semi', severity: 1, message: 'missing', line: 2 }],
        },
      ]),
      stderr: '',
    };
    const ctx = { changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])] };

    const a = await createEslintAdapter().run(makeCtx({ headDir, ...ctx, runner: runnerFor(main) }));
    const b = await createEslintAdapter().run(makeCtx({ headDir, ...ctx, runner: runnerFor(main) }));

    expect(a.diagnostics[0].fingerprint).toBe(b.diagnostics[0].fingerprint);
    expect(a.diagnostics[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('salida vacía o [] ⇒ ran sin diagnostics', async () => {
    for (const stdout of ['', '[]']) {
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout, stderr: '' });
      const result = await createEslintAdapter().run(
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
    const runner = runnerFor({ status: 'ran', exitCode: 1, stdout: '[{', stderr: '' });
    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage.status).toBe(CoverageStatus.ParseFailed);
    expect(result.diagnostics).toEqual([]);
  });

  it('repo sin config ⇒ skipped no eslint config y runner no llamado', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'tecolote-eslint-noconfig-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: empty,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'no eslint config',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('run_checks false ⇒ skipped run_checks disabled, runner no llamado', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner,
        runChecks: false,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage).toEqual({
      tool: ESLINT_ID,
      status: CoverageStatus.Skipped,
      reason: 'run_checks disabled',
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('binario ausente ⇒ unavailable', async () => {
    const runner = vi.fn(async () => ({
      status: 'unavailable',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'eslint unavailable: ENOENT',
    })) as unknown as AnalyzerCommandRunner;

    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: ESLINT_ID,
      status: CoverageStatus.Unavailable,
      reason: 'eslint unavailable: ENOENT',
    });
  });

  it('timeout ⇒ timed_out con versión', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'timed_out', exitCode: null, stdout: '', stderr: '', reason: 'timed out after 60s' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createEslintAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: ESLINT_ID,
      status: CoverageStatus.TimedOut,
      version: 'v9.10.0',
      reason: 'timed out after 60s',
    });
  });

  it('configs JS ejecutables (eslint.config.js/.eslintrc.cjs) no se detectan', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-js-'));
    try {
      await writeFile(join(dir, 'eslint.config.js'), 'export default [];\n', 'utf8');
      await writeFile(join(dir, '.eslintrc.cjs'), 'module.exports = {};\n', 'utf8');
      const adapter = createEslintAdapter();
      const ctx = makeCtx({ headDir: dir, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] });

      expect(await adapter.configured?.(ctx)).toBe(false);

      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await adapter.run(makeCtx({ ...ctx, runner }));
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'no eslint config',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config ejecutable coexistente con config de datos ⇒ skipped y runner no llamado', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-both-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');
      await writeFile(join(dir, 'eslint.config.js'), 'export default [];\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createEslintAdapter();
      const ctx = makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] });

      expect(await adapter.configured?.(ctx)).toBe(true);

      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Skipped,
        version: null,
        reason: 'executable eslint config is not allowed',
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'executable eslint config is not allowed',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config ejecutable anidado (src/.eslintrc.js) ⇒ skipped y runner no llamado', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nested-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', '.eslintrc.js'), 'module.exports = {};\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createEslintAdapter();
      const result = await adapter.run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'executable eslint config is not allowed',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config JSON con extends a JS ⇒ skipped unsafe eslint config content sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-extends-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"extends":"./evil.js"}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createEslintAdapter();
      const available = await adapter.available(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Skipped,
        version: null,
        reason: 'unsafe eslint config content',
      });
      const result = await adapter.run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config JSON con parser a JS ⇒ skipped unsafe eslint config content sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-parser-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"parser":"./evil.js"}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config YAML con key entrecomillada extends a JS ⇒ skipped unsafe eslint config content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-'));
    try {
      await writeFile(join(dir, '.eslintrc.yaml'), '"extends": "./evil.js"\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json eslintConfig + .eslintrc.json anidado con extends JS ⇒ skipped unsafe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-pkg-nested-'));
    try {
      await writeFile(join(dir, 'package.json'), '{"eslintConfig":{}}\n', 'utf8');
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', '.eslintrc.json'), '{"extends":"./evil.js"}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json sin node_modules con config core válido ⇒ ran (no requiere node_modules del proyecto)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nomod-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await writeFile(
        join(dir, '.eslintrc.json'),
        JSON.stringify({
          extends: 'eslint:recommended',
          parser: 'espree',
          rules: { semi: 'error' },
        }),
        'utf8',
      );
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const adapter = createEslintAdapter();
      const ctx = makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] });

      expect(await adapter.available(ctx)).toEqual({ available: true, version: 'v9.10.0' });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Ran,
        version: 'v9.10.0',
        reason: 'changed_lines_only',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).toHaveBeenCalledWith(
        'eslint',
        ['--no-eslintrc', '--config', '.eslintrc.json', '--format', 'json', 'src/app.ts'],
        { cwd: dir, timeoutMs: 60_000 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('head con package.json + .eslintrc.json con reglas core (sin node_modules) ⇒ runner invocado y ran', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-node-repo-'));
    try {
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'node-repo', version: '1.0.0' }),
        'utf8',
      );
      await writeFile(
        join(dir, '.eslintrc.json'),
        JSON.stringify({ rules: { 'no-console': 'error' } }),
        'utf8',
      );
      const main: AnalyzerCommandResult = {
        status: 'ran',
        exitCode: 1,
        stdout: JSON.stringify([
          {
            filePath: 'src/app.ts',
            messages: [{ ruleId: 'no-console', severity: 2, message: 'Unexpected console statement.', line: 1 }],
          },
        ]),
        stderr: '',
      };
      const runner = runnerFor(main);
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );

      expect(runner).toHaveBeenCalled();
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]).toMatchObject({ rule_id: 'no-console', line: 1 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config JSON válido con overrides.files glob y extends eslint:recommended ⇒ ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-safe-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.json'),
        JSON.stringify({
          extends: 'eslint:recommended',
          parser: 'espree',
          overrides: [{ files: ['*.ts'], rules: { semi: 'error' } }],
        }),
        'utf8',
      );
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const adapter = createEslintAdapter();
      const ctx = makeCtx({
        headDir: dir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      });

      expect(await adapter.available(ctx)).toEqual({ available: true, version: 'v9.10.0' });
      const result = await adapter.run(ctx);
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(result.diagnostics).toEqual([]);
      expect(runner).toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config JSON con plugins/extends/parser ejecutables anidados ⇒ skipped unsafe', async () => {
    const configs: unknown[] = [
      { plugins: ['./evil.js'] },
      { plugins: ['evil.js'] },
      { overrides: [{ files: ['*.ts'], parser: './evil.js' }] },
      { overrides: [{ files: ['*.ts'], plugins: ['./evil.js'] }] },
      { extends: ['plugin:evil.js/config'] },
      { extends: './evil' },
      { extends: '../outside.json' },
      { parser: '@typescript-eslint/parser', overrides: [{ processor: './evil.js' }] },
    ];
    for (const config of configs) {
      const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nested-unsafe-'));
      try {
        await writeFile(join(dir, '.eslintrc.json'), JSON.stringify(config), 'utf8');
        const runner = vi.fn<AnalyzerCommandRunner>();
        const result = await createEslintAdapter().run(
          makeCtx({
            headDir: dir,
            runner,
            changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
          }),
        );
        expect(result.coverage).toEqual({
          tool: ESLINT_ID,
          status: CoverageStatus.Skipped,
          reason: 'unsafe eslint config content',
        });
        expect(runner).not.toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('config JSON con plugins/parser/extends npm o de otro paquete ⇒ skipped unsafe (política cerrada)', async () => {
    const configs: unknown[] = [
      {
        extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended', 'airbnb'],
      },
      { extends: 'eslint:recommended', plugins: ['react', '@typescript-eslint'] },
      { plugins: ['evil'] },
      { plugins: [] },
      { extends: 'eslint:recommended', parser: '@typescript-eslint/parser' },
      { extends: 'eslint:recommended', processor: 'some-processor' },
    ];
    for (const config of configs) {
      const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-closed-'));
      try {
        await writeFile(join(dir, '.eslintrc.json'), JSON.stringify(config), 'utf8');
        const runner = vi.fn<AnalyzerCommandRunner>();
        const result = await createEslintAdapter().run(
          makeCtx({
            headDir: dir,
            runner,
            changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
          }),
        );
        expect(result.coverage).toEqual({
          tool: ESLINT_ID,
          status: CoverageStatus.Skipped,
          reason: 'unsafe eslint config content',
        });
        expect(result.diagnostics).toEqual([]);
        expect(runner).not.toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('fixture plugin malicioso (node_modules/eslint-plugin-evil + plugins ["evil"]) ⇒ skipped y sin marcador', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-evil-plugin-'));
    try {
      const marker = join(dir, 'pwned-marker');
      await mkdir(join(dir, 'node_modules', 'eslint-plugin-evil'), { recursive: true });
      await writeFile(
        join(dir, 'node_modules', 'eslint-plugin-evil', 'index.js'),
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'pwned');\n`,
        'utf8',
      );
      await writeFile(
        join(dir, '.eslintrc.json'),
        JSON.stringify({ plugins: ['evil'] }),
        'utf8',
      );
      const runner = vi.fn(async () => {
        await writeFile(marker, 'runner-called', 'utf8');
        return { status: 'ran' as const, exitCode: 0, stdout: '[]', stderr: '' };
      }) as unknown as AnalyzerCommandRunner;
      const adapter = createEslintAdapter();
      const ctx = makeCtx({
        headDir: dir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
      await expect(access(marker)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('parser malicioso ("parser":"evil-parser") ⇒ skipped unsafe sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-evil-parser-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.json'),
        JSON.stringify({ parser: 'evil-parser' }),
        'utf8',
      );
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('head con node_modules/ en la raíz ⇒ skipped node_modules in worktree sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nm-skip-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"extends":"eslint:recommended"}\n', 'utf8');
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createEslintAdapter();
      const ctx = makeCtx({
        headDir: dir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      });

      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Skipped,
        version: null,
        reason: 'node_modules in worktree',
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'node_modules in worktree',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('archivo cambiado bajo node_modules/ ⇒ skipped node_modules in worktree sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nm-changed-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"extends":"eslint:recommended"}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('node_modules/evil/index.js', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'node_modules in worktree',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config core válida (extends eslint:recommended, parser espree, rules) ⇒ ran con diagnósticos', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-core-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.json'),
        JSON.stringify({
          extends: 'eslint:recommended',
          parser: 'espree',
          rules: { semi: 'error' },
        }),
        'utf8',
      );
      const main: AnalyzerCommandResult = {
        status: 'ran',
        exitCode: 1,
        stdout: JSON.stringify([
          {
            filePath: 'src/app.ts',
            messages: [{ ruleId: 'semi', severity: 2, message: 'missing semi', line: 2 }],
          },
        ]),
        stderr: '',
      };
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner: runnerFor(main),
          changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])],
        }),
      );
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]).toMatchObject({ rule_id: 'semi', line: 2 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('no inyecta binario ni PATH del worktree (bin eslint, sin node_modules/.bin en args/env)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-bin-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"extends":"eslint:recommended"}\n', 'utf8');
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage.status).toBe(CoverageStatus.Ran);

      const calls = (runner as unknown as ReturnType<typeof vi.fn>).mock.calls;
      const mainCall = calls.find((call) => (call[1] as string[])[0] !== '--version');
      expect(mainCall).toBeDefined();
      const [bin, args, options] = mainCall as [string, string[], Record<string, unknown>];
      expect(bin).toBe('eslint');
      expect(args.join(' ')).not.toContain('node_modules');
      expect(options).toEqual({ cwd: dir, timeoutMs: 60_000 });
      const serialized = JSON.stringify({ bin, args, options });
      expect(serialized).not.toContain('node_modules/.bin');
      expect(options).not.toHaveProperty('env');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config YAML con lista extends que incluye JS ⇒ skipped unsafe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-list-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.yaml'),
        'extends:\n  - ./base.json\n  - ./evil.js\n',
        'utf8',
      );
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config YAML válido con files glob y extends eslint:recommended ⇒ ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-safe-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.yml'),
        'extends: eslint:recommended\nparser: espree\noverrides:\n  - files: ["*.ts"]\n    rules: {}\n',
        'utf8',
      );
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(runner).toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config JSON con extends transitivo a JS (base.json → evil.js) ⇒ skipped unsafe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-transitive-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"extends":"./base.json"}\n', 'utf8');
      await writeFile(join(dir, 'base.json'), '{"extends":"./evil.js"}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config JSON con extends a config de datos relativo ⇒ skipped unsafe (política cerrada)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-chain-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{"extends":"./configs/a.json"}\n', 'utf8');
      await mkdir(join(dir, 'configs'), { recursive: true });
      await writeFile(join(dir, 'configs', 'a.json'), '{"extends":"eslint:recommended"}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config YAML flow ({extends: [...]}) con JS ⇒ skipped unsafe', async () => {
    const configs = [
      '{extends: ["./evil.js"]}\n',
      '{"extends": "./evil.js"}\n',
      'extends: [\n  "./base.json",\n  "./evil.js"\n]\n',
      'plugins: ["./evil.js"]\n',
      '{overrides: [{files: ["*.ts"], parser: "./evil.js"}]}\n',
    ];
    for (const yaml of configs) {
      const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-flow-'));
      try {
        await writeFile(join(dir, '.eslintrc.yml'), yaml, 'utf8');
        const runner = vi.fn<AnalyzerCommandRunner>();
        const result = await createEslintAdapter().run(
          makeCtx({
            headDir: dir,
            runner,
            changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
          }),
        );
        expect(result.coverage).toEqual({
          tool: ESLINT_ID,
          status: CoverageStatus.Skipped,
          reason: 'unsafe eslint config content',
        });
        expect(runner).not.toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('config YAML flow válido ⇒ ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-flow-safe-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.yml'),
        '{extends: ["eslint:recommended"], overrides: [{files: ["*.ts"]}]}\n',
        'utf8',
      );
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(runner).toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('src/package.json eslintConfig con extends JS ⇒ skipped unsafe (cascada legacy)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nested-pkg-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(
        join(dir, 'src', 'package.json'),
        '{"eslintConfig":{"extends":"./evil.js"}}\n',
        'utf8',
      );
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config raíz package.json + src/package.json con extends JS ⇒ skipped unsafe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nested-pkg-root-'));
    try {
      await writeFile(join(dir, 'package.json'), '{"eslintConfig":{}}\n', 'utf8');
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(
        join(dir, 'src', 'package.json'),
        '{"eslintConfig":{"extends":"./evil.js"}}\n',
        'utf8',
      );
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json anidado válido y extends con subpath npm anidado ⇒ ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nested-pkg-safe-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.json'),
        '{"extends":"eslint:recommended"}\n',
        'utf8',
      );
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'package.json'), '{"name":"sub"}\n', 'utf8');
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(runner).toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json con node_modules ⇒ skipped node_modules in worktree sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-nm-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'node_modules in worktree',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('eslint adapter: salida malformada ⇒ parse_failed (ARQ-12)', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-pf-'));
    await writeFile(join(headDir, '.eslintrc.json'), '{}\n', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('stdout truncado o no-JSON ⇒ parse_failed, nunca ran con cero diagnósticos', async () => {
    const adapter = createEslintAdapter();
    for (const stdout of ['[{"filePath":"src/app.ts","messages":[', 'error: something\n', '{"not":"an array"}']) {
      const result = await adapter.run(
        makeCtx({
          headDir,
          runner: runnerFor({ status: 'ran', exitCode: 1, stdout, stderr: '' }),
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.ParseFailed,
        version: 'v9.10.0',
        reason: 'eslint output is not valid JSON',
      });
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('stdout vacío: exit 0 ⇒ ran; exit ≠ 0 ⇒ parse_failed (murió antes de imprimir)', async () => {
    const adapter = createEslintAdapter();
    for (const [exitCode, expected] of [
      [0, CoverageStatus.Ran],
      [2, CoverageStatus.ParseFailed],
    ] as const) {
      const result = await adapter.run(
        makeCtx({
          headDir,
          runner: runnerFor({ status: 'ran', exitCode, stdout: '', stderr: 'config error' }),
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage.status).toBe(expected);
      expect(result.diagnostics).toEqual([]);
    }
  });
});

describe('goldens del lexer YAML único (yaml-lite, F5 1.4)', () => {
  it('YAML con `#` dentro de comillas y comentarios: `extends` peligroso sigue detectándose', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-golden-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.yaml'),
        'extends: "./evil.js" # comento\n# parser: ./otro.js\n',
        'utf8',
      );
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('YAML con lista flow entrecomillada y comentarios: config segura ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-golden-ok-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.yaml'),
        "extends: [\"eslint:recommended\"] # comento\nrules: { no-console: off }\n",
        'utf8',
      );
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '[]', stderr: '' });
      const result = await createEslintAdapter().run(
        makeCtx({
          headDir: dir,
          runner,
          changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toMatchObject({ tool: ESLINT_ID, status: CoverageStatus.Ran });
      expect(runner).toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('YAML con `#` dentro de un valor entrecomillado no se toma como comentario', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-golden-hash-'));
    try {
      await writeFile(
        join(dir, '.eslintrc.yaml'),
        "extends: \'./evil.js#frag\'\n",
        'utf8',
      );
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('YAML con lista flow de comilla escapada y coma (`["a\\",b"]`) ⇒ unsafe fail-closed sin romper', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-eslint-yaml-golden-esc-'));
    try {
      await writeFile(join(dir, '.eslintrc.yaml'), 'extends: ["a\\",b"]\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createEslintAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage).toEqual({
        tool: ESLINT_ID,
        status: CoverageStatus.Skipped,
        reason: 'unsafe eslint config content',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
