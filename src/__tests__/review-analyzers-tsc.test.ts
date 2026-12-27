import { describe, it, expect, vi } from 'vitest';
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
import { createTscAdapter } from '../review/analyzers/tsc.js';
import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from '../review/analyzers/types.js';

const VERSION_RESULT: AnalyzerCommandResult = {
  status: 'ran',
  exitCode: 0,
  stdout: 'Version 5.7.3\n',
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

describe('tsc adapter', () => {
  it('parsea error/warning y filtra a líneas cambiadas', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 2,
      stdout: [
        "src/app.ts(3,10): error TS2322: Type 'string' is not assignable to type 'number'.",
        "src/app.ts(6,1): warning TS6133: 'x' is declared but its value is never read.",
      ].join('\n'),
      stderr: '',
    };
    const adapter = createTscAdapter();
    const ctx = makeCtx({
      runner: runnerFor(main),
      changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 6 }])],
    });

    const result = await adapter.run(ctx);

    expect(result.coverage).toEqual({
      tool: 'tsc',
      status: CoverageStatus.Ran,
      version: 'Version 5.7.3',
      reason: 'changed_lines_only',
    });
    expect(result.diagnostics).toHaveLength(2);

    const [first, second] = result.diagnostics;
    expect(first).toMatchObject({
      tool: 'tsc',
      rule_id: 'TS2322',
      path: 'src/app.ts',
      line: 3,
      severity: 'error',
      message: "Type 'string' is not assignable to type 'number'.",
      exit_code: 2,
    });
    expect(first).not.toHaveProperty('end_line');
    expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    expect(second).toMatchObject({
      tool: 'tsc',
      rule_id: 'TS6133',
      path: 'src/app.ts',
      line: 6,
      severity: 'warning',
      exit_code: 2,
    });
  });

  it('excluye diagnósticos fuera de rango y de archivos no cambiados', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: [
        'src/app.ts(3,10): error TS2322: in range',
        'src/app.ts(10,1): warning TS6133: out of range',
        'src/other.ts(4,1): error TS2551: not changed',
      ].join('\n'),
      stderr: '',
    };
    const adapter = createTscAdapter();
    const ctx = makeCtx({
      runner: runnerFor(main),
      changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 5 }])],
    });

    const result = await adapter.run(ctx);

    expect(result.diagnostics.map((d) => d.path + ':' + d.line)).toEqual(['src/app.ts:3']);
  });

  it('normaliza path absoluto bajo el head a relativo', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: '/worktree/src/app.ts(3,10): error TS2322: boom',
      stderr: '',
    };
    const adapter = createTscAdapter();
    const ctx = makeCtx({
      runner: runnerFor(main),
      changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 3 }])],
    });

    const result = await adapter.run(ctx);

    expect(result.diagnostics[0].path).toBe('src/app.ts');
  });

  it('normaliza separadores Windows a /', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: 'src\\app.ts(3,10): error TS2322: boom',
      stderr: '',
    };
    const adapter = createTscAdapter();
    const ctx = makeCtx({
      runner: runnerFor(main),
      changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 3 }])],
    });

    const result = await adapter.run(ctx);

    expect(result.diagnostics[0].path).toBe('src/app.ts');
  });

  it('produce fingerprints estables entre corridas', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: 'src/app.ts(3,10): error TS2322: boom',
      stderr: '',
    };
    const ctx = makeCtx({
      changedFiles: [makeFile('src/app.ts', [{ start: 3, end: 3 }])],
    });

    const a = await createTscAdapter().run(makeCtx({ ...ctx, runner: runnerFor(main) }));
    const b = await createTscAdapter().run(makeCtx({ ...ctx, runner: runnerFor(main) }));

    expect(a.diagnostics[0].fingerprint).toBe(b.diagnostics[0].fingerprint);
  });

  it('ENOENT ⇒ unavailable con razón y sin diagnósticos', async () => {
    const runner = vi.fn(async () => ({
      status: 'unavailable',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'tsc unavailable: ENOENT',
    })) as unknown as AnalyzerCommandRunner;
    const adapter = createTscAdapter();

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.coverage).toEqual({
      tool: 'tsc',
      status: CoverageStatus.Unavailable,
      reason: 'tsc unavailable: ENOENT',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('timeout ⇒ timed_out con razón y versión', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'timed_out', exitCode: null, stdout: '', stderr: '', reason: 'timed out after 60s' };
    }) as unknown as AnalyzerCommandRunner;
    const adapter = createTscAdapter();

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.coverage).toEqual({
      tool: 'tsc',
      status: CoverageStatus.TimedOut,
      version: 'Version 5.7.3',
      reason: 'timed out after 60s',
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('run_checks false ⇒ skipped sin ejecutar el binario', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const adapter = createTscAdapter();

    const result = await adapter.run(makeCtx({ runner, runChecks: false }));

    expect(result.coverage).toEqual({
      tool: 'tsc',
      status: CoverageStatus.Skipped,
      reason: 'run_checks disabled',
    });
    expect(result.diagnostics).toEqual([]);
    expect(runner).not.toHaveBeenCalled();
  });

  it('package.json sin node_modules ⇒ unavailable dependencies not installed, runner no llamado', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-tsc-nomod-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createTscAdapter();
      const ctx = makeCtx({ headDir: dir, runner });

      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: 'dependencies not installed in isolated worktree',
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: 'tsc',
        status: CoverageStatus.Unavailable,
        reason: 'dependencies not installed in isolated worktree',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json con node_modules ⇒ ejecuta normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-tsc-nm-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '', stderr: '' });
      const result = await createTscAdapter().run(makeCtx({ headDir: dir, runner }));
      expect(result.coverage.status).toBe(CoverageStatus.Ran);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('sin package.json ⇒ comportamiento normal (no se marca unavailable)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-tsc-nopkg-'));
    try {
      const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '', stderr: '' });
      const result = await createTscAdapter().run(makeCtx({ headDir: dir, runner }));
      expect(result.coverage.status).toBe(CoverageStatus.Ran);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
