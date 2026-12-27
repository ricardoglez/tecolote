import { describe, it, expect } from 'vitest';
import { computePackHealth } from '../review/pack-health.js';
import {
  ChangedFileStatus,
  CiState,
  CommandStatus,
  CoverageStatus,
  FindingOrigin,
  PackVersion,
  PolicyStatus,
  SymbolsProvider,
  SymbolsStatus,
  type ChangedFile,
  type ReviewPack,
} from '../types/review.types.js';
import { PackHealthFactId, PackHealthLevel } from '../types/review-health.types.js';

function makeFile(path: string): ChangedFile {
  return {
    path,
    status: ChangedFileStatus.Modified,
    additions: 1,
    deletions: 1,
    language: null,
    binary: false,
    hunks: [],
    changed_line_ranges: { new: [], old: [] },
  };
}

function makePack(overrides: Partial<ReviewPack> = {}): ReviewPack {
  return {
    schema_version: 1,
    pack_version: PackVersion.V1,
    repo: 'octo/test-repo',
    pr_number: 42,
    head_sha: 'h'.repeat(40),
    base_sha: 'b'.repeat(40),
    merge_base: 'b'.repeat(40),
    changed_files: [makeFile('src/a.ts')],
    specs: {
      has_openspec: false,
      status: CommandStatus.Ran,
      requirements: [],
      validation: { status: CommandStatus.Ran, exit_code: 0, stdout: '', stderr: '' },
    },
    ci: { state: CiState.Success, total_count: 1, statuses: [] },
    policy: {
      status: PolicyStatus.Missing,
      symbols: SymbolsProvider.None,
      checks: [],
      rules: [],
      limits: { max_files: 80, max_diff_lines: 3000 },
    },
    limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    coverage: { analyzers: [{ tool: 'tsc', status: CoverageStatus.Ran }] },
    symbols: { status: SymbolsStatus.Skipped, provider: null, confidence: null, reason: null },
    diagnostics: [],
    pack_hash: '0'.repeat(64),
    ...overrides,
  };
}

describe('computePackHealth', () => {
  it('un pack sano devuelve level ok sin hechos', () => {
    expect(computePackHealth(makePack())).toEqual({ level: PackHealthLevel.Ok, facts: [] });
  });

  it('es determinista y pura: dos llamadas con el mismo pack dan el mismo objeto', () => {
    const pack = makePack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    expect(computePackHealth(pack)).toEqual(computePackHealth(pack));
  });

  it.each([CiState.Failure, CiState.Error])('ci %s es blocking con origin ci', (state) => {
    const health = computePackHealth(makePack({ ci: { state, total_count: 1, statuses: [] } }));
    expect(health.level).toBe(PackHealthLevel.Blocking);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.CiFailure,
        level: PackHealthLevel.Blocking,
        required_origin: FindingOrigin.Ci,
      },
    ]);
  });

  it.each([
    [CiState.Pending, PackHealthFactId.CiPending],
    [CiState.NoChecks, PackHealthFactId.CiNoChecks],
    [CiState.Unavailable, PackHealthFactId.CiUnavailable],
  ])('ci %s es attention con origin ci', (state, id) => {
    const health = computePackHealth(makePack({ ci: { state, total_count: 0, statuses: [] } }));
    expect(health.level).toBe(PackHealthLevel.Attention);
    expect(health.facts).toEqual([
      { id, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Ci },
    ]);
  });

  it('ci success no produce hecho', () => {
    expect(computePackHealth(makePack({ ci: { state: CiState.Success, total_count: 1, statuses: [] } })).facts)
      .toEqual([]);
  });

  it('specs.failed (exit_code ≠ 0) es blocking con origin spec', () => {
    const pack = makePack({
      specs: {
        has_openspec: true,
        status: CommandStatus.Ran,
        requirements: [],
        validation: { status: CommandStatus.Ran, exit_code: 2, stdout: '', stderr: 'fail' },
      },
    });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Blocking);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.SpecsFailed,
        level: PackHealthLevel.Blocking,
        required_origin: FindingOrigin.Spec,
      },
    ]);
  });

  it('specs con exit_code 0 no produce hecho', () => {
    const pack = makePack({
      specs: {
        has_openspec: true,
        status: CommandStatus.Ran,
        requirements: [],
        validation: { status: CommandStatus.Ran, exit_code: 0, stdout: '', stderr: '' },
      },
    });
    expect(computePackHealth(pack).facts).toEqual([]);
  });

  it('specs ran con exit_code null (timeout/señal) es specs.unavailable, nunca ok', () => {
    const pack = makePack({
      specs: {
        has_openspec: true,
        status: CommandStatus.Ran,
        requirements: [],
        validation: {
          status: CommandStatus.Ran,
          exit_code: null,
          stdout: '',
          stderr: 'timed out',
          error: 'timed out after 30s',
        },
      },
    });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Attention);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.SpecsUnavailable,
        level: PackHealthLevel.Attention,
        required_origin: FindingOrigin.Spec,
      },
    ]);
  });

  it('specs.unavailable es attention con origin spec', () => {
    const pack = makePack({
      specs: {
        has_openspec: true,
        status: CommandStatus.Unavailable,
        requirements: [],
        validation: { status: CommandStatus.Unavailable, exit_code: null, stdout: '', stderr: '' },
      },
    });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Attention);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.SpecsUnavailable,
        level: PackHealthLevel.Attention,
        required_origin: FindingOrigin.Spec,
      },
    ]);
  });

  it('policy.invalid es attention con origin policy', () => {
    const base = makePack();
    const pack = makePack({
      policy: { ...base.policy, status: PolicyStatus.Invalid, error: 'bad yaml' },
    });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Attention);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.PolicyInvalid,
        level: PackHealthLevel.Attention,
        required_origin: FindingOrigin.Policy,
      },
    ]);
  });

  it.each([
    [CoverageStatus.TimedOut],
    [CoverageStatus.Unavailable],
    [CoverageStatus.ParseFailed],
  ])('analyzer %s es analyzers.degraded attention con origin tool', (status) => {
    const pack = makePack({ coverage: { analyzers: [{ tool: 'eslint', status }] } });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Attention);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.AnalyzersDegraded,
        level: PackHealthLevel.Attention,
        required_origin: FindingOrigin.Tool,
      },
    ]);
  });

  it('analyzers ran o skipped no son degradados', () => {
    const pack = makePack({
      coverage: {
        analyzers: [
          { tool: 'eslint', status: CoverageStatus.Ran },
          { tool: 'tsc', status: CoverageStatus.Skipped },
        ],
      },
    });
    expect(computePackHealth(pack).facts).toEqual([]);
  });

  it('limits.truncated es attention con origin agent', () => {
    const pack = makePack({
      limits: { max_files: 80, max_diff_lines: 3000, truncated: true, omitted: ['src/b.ts'] },
    });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Attention);
    expect(health.facts).toEqual([
      {
        id: PackHealthFactId.LimitsTruncated,
        level: PackHealthLevel.Attention,
        required_origin: FindingOrigin.Agent,
      },
    ]);
  });

  it('blocking gana y los hechos salen en el orden fijo de la tabla', () => {
    const base = makePack();
    const pack = makePack({
      ci: { state: CiState.Failure, total_count: 1, statuses: [] },
      specs: {
        has_openspec: true,
        status: CommandStatus.Ran,
        requirements: [],
        validation: { status: CommandStatus.Ran, exit_code: 1, stdout: '', stderr: '' },
      },
      policy: { ...base.policy, status: PolicyStatus.Invalid, error: 'x' },
      coverage: { analyzers: [{ tool: 'eslint', status: CoverageStatus.TimedOut }] },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: true, omitted: [] },
    });
    const health = computePackHealth(pack);
    expect(health.level).toBe(PackHealthLevel.Blocking);
    expect(health.facts.map((f) => f.id)).toEqual([
      PackHealthFactId.CiFailure,
      PackHealthFactId.SpecsFailed,
      PackHealthFactId.PolicyInvalid,
      PackHealthFactId.AnalyzersDegraded,
      PackHealthFactId.LimitsTruncated,
    ]);
  });

  it('acepta un pack v2 por los mismos campos', () => {
    const v2 = {
      ...makePack(),
      pack_version: PackVersion.V2,
      ci: { state: CiState.Pending, total_count: 1, statuses: [] },
      source_hash: 's'.repeat(64),
      evidence_hash: 'e'.repeat(64),
    };
    const health = computePackHealth(v2 as unknown as ReviewPack);
    expect(health.facts.map((f) => f.id)).toEqual([PackHealthFactId.CiPending]);
  });
});
