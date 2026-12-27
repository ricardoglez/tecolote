import { describe, it, expect, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  ChangedFileStatus,
  CiState,
  PolicyStatus,
  SymbolsProvider,
  SymbolsStatus,
  type ChangedFile,
  type ReviewPolicy,
} from '../types/review.types.js';
import {
  CODEGRAPH_CONFIDENCE,
  buildSymbolsSection,
  type SymbolsSectionContext,
} from '../review/symbols.js';
import { buildReviewPack } from '../review/pack.js';
import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
} from '../review/analyzers/types.js';

const execFileAsync = promisify(execFile);

function makePolicy(symbols: SymbolsProvider): ReviewPolicy {
  return {
    status: PolicyStatus.Valid,
    symbols,
    checks: [],
    rules: [],
    limits: { max_files: 80, max_diff_lines: 3000 },
  };
}

function makeChangedFile(
  path: string,
  ranges: Array<{ start: number; end: number }>,
): ChangedFile {
  return {
    path,
    status: ChangedFileStatus.Modified,
    additions: 1,
    deletions: 0,
    language: 'typescript',
    binary: false,
    hunks: [],
    changed_line_ranges: { new: ranges, old: [] },
  };
}

function ran(stdout: string, exitCode = 0): AnalyzerCommandResult {
  return { status: 'ran', exitCode, stdout, stderr: '' };
}

function runnerFor(outputs: Record<string, string>): AnalyzerCommandRunner {
  return vi.fn(async (_bin: string, args: string[]) => {
    const key = args[0];
    return ran(outputs[key] ?? '{}');
  }) as unknown as AnalyzerCommandRunner;
}

describe('buildSymbolsSection', () => {
  it('symbols none ⇒ skipped sin invocar runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-none-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.None),
        runner,
      });
      expect(result).toEqual({
        status: SymbolsStatus.Skipped,
        provider: SymbolsProvider.None,
        confidence: null,
        reason: null,
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph sin .codegraph ⇒ auto-init: si init falla, unavailable con razón', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-initfail-'));
    try {
      const runner = vi.fn(async (_bin: string, args: string[]) =>
        args[0] === 'init' ? ran('init failed', 1) : ran('{}'),
      ) as unknown as AnalyzerCommandRunner;
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result.status).toBe(SymbolsStatus.Unavailable);
      expect(result.provider).toBe(SymbolsProvider.Codegraph);
      expect(result.confidence).toBeNull();
      expect(result.reason).toBe('codegraph init exited with code 1');
      const calls = (runner as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((call) => (call[1] as string[])[0])).toEqual(['init']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph sin .codegraph ⇒ auto-init crea el índice y sigue con query/affected/callers/callees', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-initok-'));
    try {
      const outputs: Record<string, string> = {
        query: JSON.stringify([
          { node: { kind: 'function', name: 'changedFn', filePath: 'src/a.ts', startLine: 10, endLine: 20 } },
        ]),
        affected: JSON.stringify({ changedFiles: ['src/a.ts'], affectedTests: ['test/a.test.ts'] }),
        callers: JSON.stringify({
          symbol: 'changedFn',
          callers: [{ name: 'callerA', kind: 'method', filePath: 'src/b.ts', startLine: 7 }],
        }),
        callees: JSON.stringify({
          symbol: 'changedFn',
          callees: [{ name: 'callee', kind: 'function', filePath: 'src/d.ts', startLine: 9 }],
        }),
      };
      const runner = vi.fn(
        async (_bin: string, args: string[], options: { cwd: string }) => {
          if (args[0] === 'init') {
            await mkdir(join(options.cwd, '.codegraph'), { recursive: true });
            return ran('indexed');
          }
          return ran(outputs[args[0]] ?? '{}');
        },
      ) as unknown as AnalyzerCommandRunner;
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 15, end: 16 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result.status).toBe(SymbolsStatus.Ok);
      expect(result.changed_symbols).toEqual([
        { name: 'changedFn', kind: 'function', path: 'src/a.ts', line: 10 },
      ]);
      expect(result.callers).toEqual([
        { name: 'callerA', kind: 'method', path: 'src/b.ts', line: 7 },
      ]);
      expect(result.impacted_tests).toEqual(['test/a.test.ts']);
      const calls = (runner as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((call) => (call[1] as string[])[0])).toEqual([
        'init',
        'query',
        'affected',
        'callers',
        'callees',
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph sin paths cambiables ⇒ ok vacío sin invocar codegraph (ni init)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-emptypaths-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result).toEqual({
        status: SymbolsStatus.Ok,
        provider: SymbolsProvider.Codegraph,
        confidence: CODEGRAPH_CONFIDENCE,
        reason: null,
        changed_symbols: [],
        callers: [],
        callees: [],
        impacted_tests: [],
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph con sólo renombrados sin líneas cambiadas ⇒ ok vacío sin invocar codegraph (ni init)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-renamedonly-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const renamed: ChangedFile = {
        ...makeChangedFile('src/nuevo.ts', []),
        status: ChangedFileStatus.Renamed,
      };
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [renamed],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result.status).toBe(SymbolsStatus.Ok);
      expect(result.changed_symbols).toEqual([]);
      expect(result.callers).toEqual([]);
      expect(result.callees).toEqual([]);
      expect(result.impacted_tests).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph sin .codegraph y init timeout ⇒ unavailable con razón, sin lanzar', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-inittimeout-'));
    try {
      const runner = vi.fn(async (_bin: string, args: string[]) =>
        args[0] === 'init'
          ? {
              status: 'timed_out',
              exitCode: null,
              stdout: '',
              stderr: '',
              reason: 'codegraph init timed out after 60s',
            }
          : ran('{}'),
      ) as unknown as AnalyzerCommandRunner;
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result.status).toBe(SymbolsStatus.Unavailable);
      expect(result.reason).toBe('codegraph init timed out after 60s');
      const calls = (runner as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((call) => (call[1] as string[])[0])).toEqual(['init']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph sin .codegraph y init exit 0 sin crear el índice ⇒ unavailable con razón', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-initnodir-'));
    try {
      const runner = vi.fn(async () => ran('init ok', 0)) as unknown as AnalyzerCommandRunner;
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result.status).toBe(SymbolsStatus.Unavailable);
      expect(result.reason).toBe(
        'codegraph init finished without creating .codegraph in isolated worktree',
      );
      const calls = (runner as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((call) => (call[1] as string[])[0])).toEqual(['init']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph con presupuesto agotado antes del init ⇒ unavailable sin invocar runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-budget0-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
        budgetMs: 0,
      });
      expect(result.status).toBe(SymbolsStatus.Unavailable);
      expect(result.provider).toBe(SymbolsProvider.Codegraph);
      expect(result.reason).toBe('codegraph symbols budget exhausted (0 ms)');
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph con presupuesto agotado tras el init ⇒ unavailable antes de query', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-budgetmid-'));
    let now = 1_000;
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const runner = vi.fn(
        async (_bin: string, args: string[], options: { cwd: string }) => {
          if (args[0] === 'init') {
            await mkdir(join(options.cwd, '.codegraph'), { recursive: true });
            now += 50;
            return ran('indexed');
          }
          return ran('{}');
        },
      ) as unknown as AnalyzerCommandRunner;
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
        budgetMs: 20,
      });
      expect(result.status).toBe(SymbolsStatus.Unavailable);
      expect(result.reason).toBe('codegraph symbols budget exhausted (20 ms)');
      const calls = (runner as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((call) => (call[1] as string[])[0])).toEqual(['init']);
    } finally {
      dateNow.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols codegraph con índice ⇒ changed_symbols, callers, callees e impacted_tests canónicos', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-ok-'));
    try {
      await mkdir(join(dir, '.codegraph'), { recursive: true });
      const runner = runnerFor({
        query: JSON.stringify([
          { node: { kind: 'function', name: 'changedFn', filePath: 'src/a.ts', startLine: 10, endLine: 20 } },
          { node: { kind: 'function', name: 'untouchedFn', filePath: 'src/a.ts', startLine: 30, endLine: 40 } },
          { node: { kind: 'import', name: 'dep', filePath: 'src/a.ts', startLine: 1, endLine: 1 } },
          { node: { kind: 'function', name: 'otherFile', filePath: 'src/other.ts', startLine: 10, endLine: 20 } },
        ]),
        affected: JSON.stringify({
          changedFiles: ['src/a.ts'],
          affectedTests: ['test/z.test.ts', 'test/a.test.ts', 'test/a.test.ts'],
        }),
        callers: JSON.stringify({
          symbol: 'changedFn',
          callers: [
            { name: 'callerB', kind: 'function', filePath: 'src/c.ts', startLine: 5 },
            { name: 'callerA', kind: 'method', filePath: 'src/b.ts', startLine: 7 },
            { name: 'b.ts', kind: 'file', filePath: 'src/b.ts', startLine: 1 },
            { name: 'dep', kind: 'import', filePath: 'src/a.ts', startLine: 1 },
          ],
        }),
        callees: JSON.stringify({
          symbol: 'changedFn',
          callees: [{ name: 'callee', kind: 'function', filePath: 'src/d.ts', startLine: 9 }],
        }),
      });
      const ctx: SymbolsSectionContext = {
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 15, end: 16 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      };

      const result = await buildSymbolsSection(ctx);
      expect(result).toEqual({
        status: SymbolsStatus.Ok,
        provider: SymbolsProvider.Codegraph,
        confidence: CODEGRAPH_CONFIDENCE,
        reason: null,
        changed_symbols: [{ name: 'changedFn', kind: 'function', path: 'src/a.ts', line: 10 }],
        callers: [
          { name: 'callerA', kind: 'method', path: 'src/b.ts', line: 7 },
          { name: 'callerB', kind: 'function', path: 'src/c.ts', line: 5 },
        ],
        callees: [{ name: 'callee', kind: 'function', path: 'src/d.ts', line: 9 }],
        impacted_tests: ['test/a.test.ts', 'test/z.test.ts'],
      });

      const calls = (runner as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      expect(calls.map((call) => (call[1] as string[])[0])).toEqual([
        'query',
        'affected',
        'callers',
        'callees',
      ]);
      expect(calls.every((call) => (call[1] as string[]).includes('-p'))).toBe(true);
      expect(await buildSymbolsSection(ctx)).toEqual(result);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('cli codegraph ausente ⇒ unavailable con razón y pack válido (sin lanzar)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-symbols-cli-'));
    try {
      await mkdir(join(dir, '.codegraph'), { recursive: true });
      const runner = vi.fn(async () => ({
        status: 'unavailable',
        exitCode: null,
        stdout: '',
        stderr: '',
        reason: 'codegraph unavailable: ENOENT',
      })) as unknown as AnalyzerCommandRunner;
      const result = await buildSymbolsSection({
        headDir: dir,
        changedFiles: [makeChangedFile('src/a.ts', [{ start: 1, end: 2 }])],
        policy: makePolicy(SymbolsProvider.Codegraph),
        runner,
      });
      expect(result.status).toBe(SymbolsStatus.Unavailable);
      expect(result.provider).toBe(SymbolsProvider.Codegraph);
      expect(result.reason).toBe('codegraph unavailable: ENOENT');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

describe('buildReviewPack symbols integration', () => {
  it('symbols: codegraph sin índice y con init fallando ⇒ unavailable, pack válido y limpio', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-symbols-'));
    try {
      await runGit(['init', '--quiet'], dir);
      await runGit(['config', 'user.email', 'test@example.com'], dir);
      await runGit(['config', 'user.name', 'Test'], dir);
      await writeFile(
        join(dir, '.tecolote.yaml'),
        ['version: 1', 'symbols: codegraph', ''].join('\n'),
        'utf8',
      );
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'app.ts'), 'export function a(): number { return 1; }\n', 'utf8');
      await runGit(['add', '.'], dir);
      await runGit(['commit', '--quiet', '-m', 'base'], dir);
      const baseSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();
      await writeFile(join(dir, 'src', 'app.ts'), 'export function a(): number { return 2; }\n', 'utf8');
      await runGit(['add', 'src/app.ts'], dir);
      await runGit(['commit', '--quiet', '-m', 'head'], dir);
      const headSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();

      const symbolsRunner = vi.fn(async () => ran('init failed', 1)) as unknown as AnalyzerCommandRunner;
      const pack = await buildReviewPack({
        source: dir,
        repo: 'octo/test-repo',
        prNumber: 9,
        baseSha,
        headSha,
        ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
        symbolsRunner,
      });

      expect(pack.policy.symbols).toBe(SymbolsProvider.Codegraph);
      expect(pack.symbols.status).toBe(SymbolsStatus.Unavailable);
      expect(pack.symbols.provider).toBe(SymbolsProvider.Codegraph);
      expect(pack.symbols.reason).toContain('codegraph init exited with code 1');
      expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(pack.changed_files.map((file) => file.path)).toEqual(['src/app.ts']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('symbols: codegraph auto-init dentro del worktree aislado ⇒ pack con symbols ok', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-build-symbols-ok-'));
    try {
      await runGit(['init', '--quiet'], dir);
      await runGit(['config', 'user.email', 'test@example.com'], dir);
      await runGit(['config', 'user.name', 'Test'], dir);
      await writeFile(
        join(dir, '.tecolote.yaml'),
        ['version: 1', 'symbols: codegraph', ''].join('\n'),
        'utf8',
      );
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'app.ts'), 'export function a(): number { return 1; }\n', 'utf8');
      await runGit(['add', '.'], dir);
      await runGit(['commit', '--quiet', '-m', 'base'], dir);
      const baseSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();
      await writeFile(join(dir, 'src', 'app.ts'), 'export function a(): number { return 2; }\n', 'utf8');
      await runGit(['add', 'src/app.ts'], dir);
      await runGit(['commit', '--quiet', '-m', 'head'], dir);
      const headSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();

      const symbolsRunner = vi.fn(
        async (_bin: string, args: string[], options: { cwd: string }) => {
          if (args[0] === 'init') {
            await mkdir(join(options.cwd, '.codegraph'), { recursive: true });
            return ran('indexed');
          }
          if (args[0] === 'query') {
            return ran(
              JSON.stringify([
                { node: { kind: 'function', name: 'a', filePath: 'src/app.ts', startLine: 1, endLine: 1 } },
              ]),
            );
          }
          return ran(JSON.stringify({ callers: [], callees: [], affectedTests: [] }));
        },
      ) as unknown as AnalyzerCommandRunner;
      const pack = await buildReviewPack({
        source: dir,
        repo: 'octo/test-repo',
        prNumber: 9,
        baseSha,
        headSha,
        ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
        symbolsRunner,
      });

      expect(pack.symbols.status).toBe(SymbolsStatus.Ok);
      expect(pack.symbols.provider).toBe(SymbolsProvider.Codegraph);
      expect(pack.symbols.confidence).toBe(CODEGRAPH_CONFIDENCE);
      expect(pack.symbols.changed_symbols).toEqual([
        { name: 'a', kind: 'function', path: 'src/app.ts', line: 1 },
      ]);
      expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
