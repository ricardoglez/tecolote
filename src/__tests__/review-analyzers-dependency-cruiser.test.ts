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
import {
  createDependencyCruiserAdapter,
  DEPENDENCY_CRUISER_ID,
} from '../review/analyzers/dependency-cruiser.js';
import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from '../review/analyzers/types.js';

const VERSION_RESULT: AnalyzerCommandResult = {
  status: 'ran',
  exitCode: 0,
  stdout: '16.10.0\n',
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

describe('dependency-cruiser adapter', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-dc-'));
    await writeFile(join(headDir, '.dependency-cruiser.json'), '{}\n', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('parsea violations, mapea severidad y filtra a líneas cambiadas', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify({
        summary: {
          violations: [
            {
              from: 'src/a.ts',
              to: 'src/b.ts',
              rule: { name: 'no-circular', severity: 'error' },
              comment: 'cycle detected',
              line: 2,
            },
            {
              from: 'src/a.ts',
              to: 'src/c.ts',
              rule: { name: 'out-of-range', severity: 'error' },
              comment: 'orphan',
              line: 9,
            },
            {
              from: 'src/x.ts',
              to: 'src/y.ts',
              rule: { name: 'not-in-changed-file', severity: 'error' },
              line: 1,
            },
          ],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 3 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: DEPENDENCY_CRUISER_ID,
      status: CoverageStatus.Ran,
      version: '16.10.0',
      reason: 'changed_lines_only',
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      tool: DEPENDENCY_CRUISER_ID,
      rule_id: 'no-circular',
      path: 'src/a.ts',
      line: 2,
      severity: 'error',
      message: 'cycle detected',
      exit_code: 1,
    });
    expect(result.diagnostics[0]).not.toHaveProperty('end_line');
    expect(result.diagnostics[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('mapea severidad warn/warning/info y rule string', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 0,
      stdout: JSON.stringify({
        summary: {
          violations: [
            { from: 'src/a.ts', to: 'src/b.ts', rule: 'no-warn', severity: 'warn', line: 1 },
            { from: 'src/a.ts', to: 'src/c.ts', rule: 'no-warning', severity: 'warning', line: 2 },
            { from: 'src/a.ts', to: 'src/d.ts', rule: 'no-info', severity: 'info', line: 3 },
            { from: 'src/a.ts', to: 'src/e.ts', rule: 'no-sev', line: 4 },
          ],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 4 }])],
      }),
    );

    expect(result.diagnostics.map((d) => [d.rule_id, d.severity])).toEqual([
      ['no-warn', 'warning'],
      ['no-warning', 'warning'],
      ['no-info', 'info'],
      ['no-sev', 'warning'],
    ]);
  });

  it('severidad desconocida cae en warning', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 0,
      stdout: JSON.stringify({
        summary: {
          violations: [
            { from: 'src/a.ts', to: 'src/b.ts', rule: 'no-weird', severity: 'critical', line: 1 },
          ],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].severity).toBe('warning');
  });

  it('fallback de comment a "{from} -> {to}" y severidad desde rule string', async () => {    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 0,
      stdout: JSON.stringify({
        summary: {
          violations: [
            {
              from: 'src/a.ts',
              to: 'src/b.ts',
              rule: { name: 'no-circular' },
              line: 2,
            },
          ],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 2, end: 2 }])],
      }),
    );

    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'no-circular',
      severity: 'warning',
      message: 'src/a.ts -> src/b.ts',
    });
  });

  it('fallback de path a `to` cuando `from` falta', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 0,
      stdout: JSON.stringify({
        summary: {
          violations: [{ to: 'src/b.ts', ruleName: 'no-circular', line: 1 }],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/b.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'no-circular',
      path: 'src/b.ts',
      severity: 'warning',
    });
  });

  it('produce fingerprints estables y exit_code estable entre corridas', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 3,
      stdout: JSON.stringify({
        summary: {
          violations: [{ from: 'src/a.ts', to: 'src/b.ts', rule: 'x', line: 2 }],
        },
      }),
      stderr: '',
    };
    const ctx = { changedFiles: [makeFile('src/a.ts', [{ start: 2, end: 2 }])] };

    const a = await createDependencyCruiserAdapter().run(
      makeCtx({ headDir, ...ctx, runner: runnerFor(main) }),
    );
    const b = await createDependencyCruiserAdapter().run(
      makeCtx({ headDir, ...ctx, runner: runnerFor(main) }),
    );

    expect(a.diagnostics[0].fingerprint).toBe(b.diagnostics[0].fingerprint);
    expect(a.diagnostics[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a.diagnostics[0].exit_code).toBe(3);
  });

  it('salida vacía (exit 0) ⇒ ran; {} sin summary o vacía con exit ≠ 0 ⇒ parse_failed (ARQ-12)', async () => {
    for (const [stdout, exitCode, expected] of [
      ['', 0, CoverageStatus.Ran],
      ['{}', 0, CoverageStatus.ParseFailed],
      ['', 1, CoverageStatus.ParseFailed],
    ] as const) {
      const runner = runnerFor({ status: 'ran', exitCode, stdout, stderr: '' });
      const result = await createDependencyCruiserAdapter().run(
        makeCtx({
          headDir,
          runner,
          changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage.status).toBe(expected);
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('JSON inválido ⇒ parse_failed sin diagnostics sin lanzar (ARQ-12)', async () => {
    const runner = runnerFor({
      status: 'ran',
      exitCode: 1,
      stdout: '{oops',
      stderr: '',
    });
    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage.status).toBe(CoverageStatus.ParseFailed);
    expect(result.diagnostics).toEqual([]);
  });

  it('sin config ⇒ skipped no dependency-cruiser config y runner no llamado', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'tecolote-dc-noconfig-'));
    try {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await createDependencyCruiserAdapter().run(
        makeCtx({
          headDir: empty,
          runner,
          changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: DEPENDENCY_CRUISER_ID,
        status: CoverageStatus.Skipped,
        reason: 'no dependency-cruiser config',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('ejecuta depcruise con --output-type json --config <rel> .', async () => {
    const runner = runnerFor({ status: 'ran', exitCode: 0, stdout: '{}', stderr: '' });
    await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(runner).toHaveBeenCalledWith(
      'depcruise',
      ['--output-type', 'json', '--config', '.dependency-cruiser.json', '.'],
      { cwd: headDir, timeoutMs: 60_000 },
    );
  });

  it('run_checks false ⇒ skipped run_checks disabled, runner no llamado', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner,
        runChecks: false,
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
      }),
    );
    expect(result.coverage).toEqual({
      tool: DEPENDENCY_CRUISER_ID,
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
      reason: 'depcruise unavailable: ENOENT',
    })) as unknown as AnalyzerCommandRunner;

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: DEPENDENCY_CRUISER_ID,
      status: CoverageStatus.Unavailable,
      reason: 'depcruise unavailable: ENOENT',
    });
  });

  it('timeout ⇒ timed_out con versión', async () => {
    const runner = vi.fn(async (bin: string, args: string[]) => {
      if (args[0] === '--version') {
        return VERSION_RESULT;
      }
      return { status: 'timed_out', exitCode: null, stdout: '', stderr: '', reason: 'timed out after 60s' };
    }) as unknown as AnalyzerCommandRunner;

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner,
        changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
      }),
    );

    expect(result.coverage).toEqual({
      tool: DEPENDENCY_CRUISER_ID,
      status: CoverageStatus.TimedOut,
      version: '16.10.0',
      reason: 'timed out after 60s',
    });
  });

  it('violation sin line ancla a la primera línea cambiada del archivo', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 1,
      stdout: JSON.stringify({
        summary: {
          violations: [{ from: 'src/a.ts', to: 'src/b.ts', rule: 'no-circular', comment: 'cycle' }],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 5, end: 6 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'no-circular',
      path: 'src/a.ts',
      line: 5,
      severity: 'warning',
    });
  });

  it('respeta line explícito y excluye fuera de rango o archivo no cambiado', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 0,
      stdout: JSON.stringify({
        summary: {
          violations: [
            { from: 'src/a.ts', to: 'src/b.ts', rule: 'in-range', line: 6 },
            { from: 'src/a.ts', to: 'src/c.ts', rule: 'out-of-range', line: 1 },
            { from: 'src/x.ts', to: 'src/y.ts', rule: 'not-changed', line: 5 },
          ],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 5, end: 6 }])],
      }),
    );

    expect(result.diagnostics.map((d) => d.rule_id)).toEqual(['in-range']);
  });

  it('resuelve línea desde modules[].dependencies[] cuando la violación no trae line', async () => {
    const main: AnalyzerCommandResult = {
      status: 'ran',
      exitCode: 0,
      stdout: JSON.stringify({
        modules: [
          { source: 'src/a.ts', dependencies: [{ resolved: 'src/b.ts', line: 7 }] },
        ],
        summary: {
          violations: [{ from: 'src/a.ts', to: 'src/b.ts', rule: 'no-circular', comment: 'cycle' }],
        },
      }),
      stderr: '',
    };

    const result = await createDependencyCruiserAdapter().run(
      makeCtx({
        headDir,
        runner: runnerFor(main),
        changedFiles: [makeFile('src/a.ts', [{ start: 7, end: 7 }])],
      }),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rule_id: 'no-circular',
      path: 'src/a.ts',
      line: 7,
    });
  });

  it('config JS ejecutable (.dependency-cruiser.js) no se detecta', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-dc-js-'));
    try {
      await writeFile(join(dir, '.dependency-cruiser.js'), 'module.exports = {};\n', 'utf8');
      const adapter = createDependencyCruiserAdapter();
      const ctx = makeCtx({ headDir: dir, changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])] });

      expect(await adapter.configured?.(ctx)).toBe(false);

      const runner = vi.fn<AnalyzerCommandRunner>();
      const result = await adapter.run(makeCtx({ ...ctx, runner }));
      expect(result.coverage).toEqual({
        tool: DEPENDENCY_CRUISER_ID,
        status: CoverageStatus.Skipped,
        reason: 'no dependency-cruiser config',
      });
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json sin node_modules ⇒ unavailable dependencies not installed, runner no llamado', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-dc-nomod-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await writeFile(join(dir, '.dependency-cruiser.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createDependencyCruiserAdapter();
      const ctx = makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])] });

      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: 'dependencies not installed in isolated worktree',
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: DEPENDENCY_CRUISER_ID,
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
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-dc-nm-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      await writeFile(join(dir, '.dependency-cruiser.json'), '{}\n', 'utf8');
      const runner = runnerFor({
        status: 'ran',
        exitCode: 0,
        stdout: '{"modules":[],"summary":{"violations":[]}}',
        stderr: '',
      });
      const result = await createDependencyCruiserAdapter().run(
        makeCtx({ headDir: dir, runner, changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])] }),
      );
      expect(result.coverage.status).toBe(CoverageStatus.Ran);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('dependency-cruiser adapter: salida malformada ⇒ parse_failed (ARQ-12)', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-dc-pf-'));
    await writeFile(join(headDir, '.dependency-cruiser.json'), '{}\n', 'utf8');
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('stdout truncado, no-JSON o sin summary.violations ⇒ parse_failed, nunca ran con cero diagnósticos', async () => {
    const adapter = createDependencyCruiserAdapter();
    for (const stdout of ['{"modules":[],"summary":','crash\n','{"modules":[]}','{"summary":{"violations":"x"}}']) {
      const result = await adapter.run(
        makeCtx({
          headDir,
          runner: runnerFor({ status: 'ran', exitCode: 1, stdout, stderr: '' }),
          changedFiles: [makeFile('src/a.ts', [{ start: 1, end: 1 }])],
        }),
      );
      expect(result.coverage).toEqual({
        tool: DEPENDENCY_CRUISER_ID,
        status: CoverageStatus.ParseFailed,
        version: '16.10.0',
        reason: 'dependency-cruiser output is not valid JSON',
      });
      expect(result.diagnostics).toEqual([]);
    }
  });
});
