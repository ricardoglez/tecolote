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
import { createAstGrepAdapter } from '../review/analyzers/ast-grep.js';
import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from '../review/analyzers/types.js';

const VERSION_RESULT: AnalyzerCommandResult = {
  status: 'ran',
  exitCode: 0,
  stdout: 'ast-grep 0.30.0\n',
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
    headDir: '',
    changedFiles: [],
    policy: makePolicy(),
    runChecks: true,
    ...overrides,
  };
}

function makeFile(path: string, ranges: LineRange[], opts: Partial<ChangedFile> = {}): ChangedFile {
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

describe('ast-grep adapter', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-sg-'));
    await mkdir(join(headDir, '.tecolote', 'rules'), { recursive: true });
    await writeFile(join(headDir, '.tecolote', 'rules', 'sgconfig.yml'), 'rules: []\n', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('parsea JSON stream y filtra a líneas cambiadas (una regla fuera de rango excluida)', async () => {
    const stream = [
      JSON.stringify({
        ruleId: 'no-any',
        severity: 'error',
        message: 'avoid any',
        file: 'src/app.ts',
        range: { start: { line: 2, column: 1 }, end: { line: 2, column: 5 } },
      }),
      JSON.stringify({
        ruleId: 'no-console',
        file: 'src/app.ts',
        range: { start: { line: 10, column: 1 }, end: { line: 10, column: 8 } },
      }),
    ].join('\n');

    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: stream, stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    const adapter = createAstGrepAdapter();
    const result = await adapter.run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 5 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: 'ast-grep',
      status: CoverageStatus.Ran,
      version: 'ast-grep 0.30.0',
      reason: 'changed_lines_only',
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      tool: 'ast-grep',
      rule_id: 'no-any',
      path: 'src/app.ts',
      line: 3,
      severity: 'error',
      message: 'avoid any',
      exit_code: 0,
    });
    expect(result.diagnostics[0]).not.toHaveProperty('end_line');
    expect(result.diagnostics[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);

    expect(runner).toHaveBeenCalledWith(
      'sg',
      ['scan', '--config', '.tecolote/rules/sgconfig.yml', '--json=stream', 'src/app.ts'],
      { cwd: headDir, timeoutMs: 60_000 },
    );
  });

  it('default de severity/message y end_line desde range.end.line', async () => {
    const stream = JSON.stringify({
      ruleId: 'rule-x',
      file: 'src/app.ts',
      range: { start: { line: 3, column: 1 }, end: { line: 5, column: 2 } },
    });

    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: stream, stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 4, end: 6 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'rule-x',
      line: 4,
      end_line: 6,
      severity: 'warning',
      message: 'rule-x',
    });
  });

  it('línea raw 0 (0-based) se conserva en línea 1 y raw 1 se filtra si sólo cambió la línea 1', async () => {
    const stream = [
      JSON.stringify({
        ruleId: 'first-line',
        file: 'src/app.ts',
        range: { start: { line: 0, column: 0 }, end: { line: 1, column: 3 } },
      }),
      JSON.stringify({
        ruleId: 'second-line',
        file: 'src/app.ts',
        range: { start: { line: 1, column: 0 }, end: { line: 2, column: 3 } },
      }),
    ].join('\n');

    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: stream, stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'first-line',
      path: 'src/app.ts',
      line: 1,
      end_line: 2,
    });
  });

  it('relativiza file absoluto bajo el head', async () => {    const stream = JSON.stringify({
      ruleId: 'rule-x',
      file: `${headDir}/src/app.ts`,
      range: { start: { line: 1, column: 1 }, end: { line: 1, column: 3 } },
    });

    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: stream, stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])],
      }),
    );

    expect(result.diagnostics[0].path).toBe('src/app.ts');
  });

  it('salida vacía ⇒ ran con diagnostics vacíos', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: '', stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])],
      }),
    );

    expect(result.coverage.status).toBe(CoverageStatus.Ran);
    expect(result.diagnostics).toEqual([]);
  });

  it('una línea JSON inválida invalida el stream ⇒ parse_failed sin diagnósticos parciales (ARQ-12)', async () => {
    const valid = JSON.stringify({
      ruleId: 'rule-x',
      file: 'src/app.ts',
      range: { start: { line: 1, column: 1 }, end: { line: 1, column: 3 } },
    });
    const stream = ['{not valid json', '', valid, '\t'].join('\n');

    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: stream, stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])],
      }),
    );

    expect(result.coverage.status).toBe(CoverageStatus.ParseFailed);
    expect(result.diagnostics).toEqual([]);
  });

  it('no ejecuta sg scan si no hay archivos aplicables ⇒ ran "no changed files"', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const result = await createAstGrepAdapter().run(
      makeCtx({ headDir, runner, changedFiles: [] }),
    );

    expect(result.coverage).toEqual({
      tool: 'ast-grep',
      status: CoverageStatus.Ran,
      reason: 'no changed files',
    });
    expect(result.diagnostics).toEqual([]);
    expect(runner).not.toHaveBeenCalled();
  });

  it('excluye archivos deleted y binarios', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: '', stderr: '' };
    }) as unknown as AnalyzerCommandRunner;

    await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [
          makeFile('src/keep.ts', [{ start: 1, end: 1 }]),
          makeFile('src/gone.ts', [], { status: ChangedFileStatus.Deleted }),
          makeFile('img.png', [], { binary: true, language: null }),
        ],
      }),
    );

    const scanCall = runner.mock.calls.find(([, args]) => args[0] === 'scan');
    expect(scanCall?.[1].slice(4)).toEqual(['src/keep.ts']);
  });

  it('ENOENT ⇒ unavailable', async () => {
    const runner = vi.fn(async () => ({
      status: 'unavailable',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'sg unavailable: ENOENT',
    })) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: 'ast-grep',
      status: CoverageStatus.Unavailable,
      reason: 'sg unavailable: ENOENT',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('timeout ⇒ timed_out', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'timed_out', exitCode: null, stdout: '', stderr: '', reason: 'timed out after 60s' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createAstGrepAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: 'ast-grep',
      status: CoverageStatus.TimedOut,
      version: 'ast-grep 0.30.0',
      reason: 'timed out after 60s',
    });
  });

  it('run_checks false ⇒ skipped sin ejecutar', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const result = await createAstGrepAdapter().run(
      makeCtx({ headDir, runner, runChecks: false, changedFiles: [makeFile('src/app.ts', [{ start: 2, end: 2 }])] }),
    );

    expect(result.coverage).toEqual({
      tool: 'ast-grep',
      status: CoverageStatus.Skipped,
      reason: 'run_checks disabled',
    });
    expect(runner).not.toHaveBeenCalled();
  });
});

describe('ast-grep adapter: línea inválida en el stream ⇒ parse_failed (ARQ-12)', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-sg-pf-'));
    await mkdir(join(headDir, '.tecolote', 'rules'), { recursive: true });
    await writeFile(join(headDir, '.tecolote', 'rules', 'sgconfig.yml'), 'rules: []\n', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('una línea no vacía que no parsea invalida todo el stream ⇒ parse_failed sin diagnósticos parciales', async () => {
    const validLine = JSON.stringify({
      ruleId: 'no-any',
      severity: 'error',
      message: 'avoid any',
      file: 'src/app.ts',
      range: { start: { line: 2, column: 1 }, end: { line: 2, column: 5 } },
    });
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'ran', exitCode: 0, stdout: `${validLine}\n{"ruleId":"trun`, stderr: '' };
    }) as unknown as AnalyzerCommandRunner;
    const adapter = createAstGrepAdapter();
    const result = await adapter.run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 5 }])],
      }),
    );
    expect(result.coverage).toEqual({
      tool: 'ast-grep',
      status: CoverageStatus.ParseFailed,
      version: 'ast-grep 0.30.0',
      reason: 'ast-grep output is not a valid JSON lines stream',
    });
    expect(result.diagnostics).toEqual([]);
  });
});
