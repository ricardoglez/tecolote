import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoverageStatus, DiagnosticSeverity, PolicyStatus, SymbolsProvider } from '../types/review.types.js';
import type { Diagnostic, ReviewPolicy } from '../types/review.types.js';
import { detectAnalyzers, runAnalyzers } from '../review/analyzers/registry.js';
import type {
  AnalyzerAdapter,
  AnalyzerContext,
  AnalyzerRunResult,
} from '../review/analyzers/types.js';

function makePolicy(checks: ReviewPolicy['checks'] = []): ReviewPolicy {
  return {
    status: PolicyStatus.Valid,
    symbols: SymbolsProvider.None,
    checks,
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

function makeDiagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
  return {
    tool: 'x',
    rule_id: 'r',
    path: 'a.ts',
    line: 1,
    severity: DiagnosticSeverity.Warning,
    message: 'm',
    fingerprint: 'f'.repeat(64),
    exit_code: 0,
    ...overrides,
  };
}

function stubAdapter(id: string, runResult: AnalyzerRunResult): AnalyzerAdapter {
  return {
    id,
    version: async () => null,
    available: async () => ({ available: true }),
    run: async () => runResult,
    coverage: (status, options) => ({
      tool: id,
      status,
      ...(options?.version !== null && options?.version !== undefined && {
        version: options.version,
      }),
      ...(options?.reason !== undefined && { reason: options.reason }),
    }),
  };
}

describe('runAnalyzers', () => {
  it('ordena coverage por tool y deduplica/ordena diagnostics', async () => {
    const shared = makeDiagnostic({ tool: 'x', path: 'a.ts', line: 1 });
    const adapters = [
      stubAdapter('beta', {
        coverage: { tool: 'beta', status: CoverageStatus.Ran },
        diagnostics: [
          makeDiagnostic({ tool: 'x', path: 'b.ts', line: 2 }),
          shared,
        ],
      }),
      stubAdapter('alpha', {
        coverage: { tool: 'alpha', status: CoverageStatus.Ran },
        diagnostics: [shared],
      }),
    ];

    const { coverage, diagnostics } = await runAnalyzers(adapters, makeCtx());

    expect(coverage.analyzers.map((a) => a.tool)).toEqual(['alpha', 'beta']);
    expect(diagnostics.map((d) => `${d.path}:${d.line}`)).toEqual(['a.ts:1', 'b.ts:2']);
  });

  it('run_checks false ⇒ no llama a run() y marca skipped run_checks disabled', async () => {
    const run = vi.fn<AnalyzerAdapter['run']>();
    const adapter: AnalyzerAdapter = {
      id: 'z',
      version: async () => null,
      available: async () => ({ available: true }),
      run,
      coverage: (status, options) => ({
        tool: 'z',
        status,
        ...(options?.reason !== undefined && { reason: options.reason }),
      }),
    };

    const { coverage, diagnostics } = await runAnalyzers([adapter], makeCtx({ runChecks: false }));

    expect(coverage.analyzers).toEqual([
      { tool: 'z', status: CoverageStatus.Skipped, reason: 'run_checks disabled' },
    ]);
    expect(diagnostics).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('un adapter que lanza se registra unavailable y no rompe el pack', async () => {
    const throwing: AnalyzerAdapter = {
      id: 'boom',
      version: async () => null,
      available: async () => ({ available: true }),
      run: async () => {
        throw new Error('boom');
      },
      coverage: (status, options) => ({
        tool: 'boom',
        status,
        ...(options?.reason !== undefined && { reason: options.reason }),
      }),
    };
    const ok = stubAdapter('ok', {
      coverage: { tool: 'ok', status: CoverageStatus.Ran },
      diagnostics: [],
    });

    const { coverage, diagnostics } = await runAnalyzers([throwing, ok], makeCtx());

    expect(coverage.analyzers).toEqual([
      { tool: 'boom', status: CoverageStatus.Unavailable, reason: 'adapter boom failed: boom' },
      { tool: 'ok', status: CoverageStatus.Ran },
    ]);
    expect(diagnostics).toEqual([]);
  });

  it('preflight: available false ⇒ coverage de disponibilidad y run no llamado', async () => {
    const run = vi.fn<AnalyzerAdapter['run']>();
    const adapter: AnalyzerAdapter = {
      id: 'missing',
      version: async () => null,
      available: async () => ({
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: 'no config',
      }),
      run,
      coverage: (status, options) => ({
        tool: 'missing',
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      }),
    };

    const { coverage, diagnostics } = await runAnalyzers([adapter], makeCtx());

    expect(coverage.analyzers).toEqual([
      { tool: 'missing', status: CoverageStatus.Unavailable, reason: 'no config' },
    ]);
    expect(diagnostics).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('preflight: available true ⇒ run es llamado', async () => {
    const run = vi.fn<AnalyzerAdapter['run']>().mockResolvedValue({
      coverage: { tool: 'ready', status: CoverageStatus.Ran },
      diagnostics: [],
    });
    const adapter: AnalyzerAdapter = {
      id: 'ready',
      version: async () => null,
      available: async () => ({ available: true, version: '1.0.0' }),
      run,
      coverage: (status, options) => ({
        tool: 'ready',
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      }),
    };

    const { coverage } = await runAnalyzers([adapter], makeCtx());

    expect(coverage.analyzers).toEqual([{ tool: 'ready', status: CoverageStatus.Ran }]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0].preflightVersion).toBe('1.0.0');
  });
});

describe('detectAnalyzers', () => {
  let headDir: string;

  beforeAll(async () => {
    headDir = await mkdtemp(join(tmpdir(), 'tecolote-reg-'));
  });

  afterAll(async () => {
    await rm(headDir, { recursive: true, force: true });
  });

  it('detecta tsc, ast-grep y un adapter por cada policy.checks', async () => {
    await writeFile(join(headDir, 'tsconfig.json'), '{}', 'utf8');
    await mkdir(join(headDir, '.tecolote', 'rules'), { recursive: true });
    await writeFile(join(headDir, '.tecolote', 'rules', 'sgconfig.yml'), 'rules: []\n', 'utf8');

    const ctx = makeCtx({
      headDir,
      policy: makePolicy([{ id: 'typecheck', run: 'tsc --noEmit' }]),
    });

    const adapters = await detectAnalyzers(ctx);

    expect(adapters.map((a) => a.id)).toEqual(['tsc', 'ast-grep', 'typecheck']);
  });

  it('sin configs ni checks devuelve una lista vacía', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'tecolote-reg-empty-'));
    try {
      const adapters = await detectAnalyzers(makeCtx({ headDir: empty }));
      expect(adapters).toEqual([]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('detecta knip, dependency-cruiser y eslint cuando su config existe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-reg-new-'));
    try {
      await writeFile(join(dir, 'knip.json'), '{}', 'utf8');
      await writeFile(join(dir, '.dependency-cruiser.json'), '{}\n', 'utf8');
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');

      const adapters = await detectAnalyzers(makeCtx({ headDir: dir }));

      expect(adapters.map((a) => a.id)).toEqual(['knip', 'dependency-cruiser', 'eslint']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('no detecta knip/dependency-cruiser/eslint sin config', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-reg-absent-'));
    try {
      const adapters = await detectAnalyzers(makeCtx({ headDir: dir }));
      expect(adapters).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('no detecta adapters con configs JS/TS ejecutables del head', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-reg-js-'));
    try {
      await writeFile(join(dir, 'knip.js'), 'export default {};\n', 'utf8');
      await writeFile(join(dir, '.dependency-cruiser.js'), 'module.exports = {};\n', 'utf8');
      await writeFile(join(dir, 'eslint.config.js'), 'export default [];\n', 'utf8');
      await writeFile(join(dir, '.eslintrc.cjs'), 'module.exports = {};\n', 'utf8');

      const adapters = await detectAnalyzers(makeCtx({ headDir: dir }));
      expect(adapters).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('runChecks false con config detectada ⇒ skipped run_checks disabled sin ejecutar', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-reg-run-'));
    try {
      await writeFile(join(dir, 'knip.json'), '{}', 'utf8');
      const ctx = makeCtx({ headDir: dir, runChecks: false });
      const adapters = await detectAnalyzers(ctx);

      expect(adapters.map((a) => a.id)).toEqual(['knip']);

      const { coverage, diagnostics } = await runAnalyzers(adapters, ctx);
      expect(coverage.analyzers).toEqual([
        { tool: 'knip', status: CoverageStatus.Skipped, reason: 'run_checks disabled' },
      ]);
      expect(diagnostics).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
