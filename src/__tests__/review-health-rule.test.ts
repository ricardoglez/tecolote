import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateReview } from '../review/validate.js';
import {
  ChangedFileStatus,
  CiState,
  CommandStatus,
  CoverageStatus,
  FindingCategory,
  FindingOrigin,
  PackVersion,
  PolicyStatus,
  ReviewSchemaVersion,
  ReviewSeverity,
  SymbolsProvider,
  SymbolsStatus,
  type Evidence,
  type Finding,
  type Review,
  type ReviewPack,
} from '../types/review.types.js';

const FILE_CONTENT = 'export const x = 1;\n';
let headDir: string;
let fileHash: string;

beforeAll(async () => {
  headDir = await mkdtemp(join(tmpdir(), 'tecolote-health-'));
  await mkdir(join(headDir, 'src'), { recursive: true });
  await writeFile(join(headDir, 'src', 'app.ts'), FILE_CONTENT, 'utf8');
  fileHash = createHash('sha256').update(FILE_CONTENT).digest('hex');
});

afterAll(async () => {
  await rm(headDir, { recursive: true, force: true });
});

function healthyPack(overrides: Partial<ReviewPack> = {}): ReviewPack {
  return {
    schema_version: 1,
    pack_version: PackVersion.V1,
    repo: 'octo/test-repo',
    pr_number: 42,
    head_sha: 'h'.repeat(40),
    base_sha: 'b'.repeat(40),
    merge_base: 'b'.repeat(40),
    changed_files: [
      {
        path: 'src/app.ts',
        status: ChangedFileStatus.Modified,
        additions: 1,
        deletions: 0,
        language: null,
        binary: false,
        hunks: [],
        changed_line_ranges: { new: [], old: [] },
      },
    ],
    specs: {
      has_openspec: false,
      status: CommandStatus.Ran,
      requirements: [],
      validation: { status: CommandStatus.Ran, exit_code: 0, stdout: '', stderr: '' },
    },
    ci: { state: CiState.Success, total_count: 1, statuses: [] },
    policy: {
      status: PolicyStatus.Valid,
      symbols: SymbolsProvider.None,
      checks: [],
      rules: [],
      limits: { max_files: 80, max_diff_lines: 3000 },
    },
    limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    coverage: { analyzers: [{ tool: 'tsc', status: CoverageStatus.Ran }] },
    symbols: { status: SymbolsStatus.Skipped, provider: null, confidence: null, reason: null },
    diagnostics: [],
    pack_hash: 'p'.repeat(64),
    ...overrides,
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'F-1',
    severity: ReviewSeverity.Nit,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Ci,
    path: 'src/app.ts',
    start_line: 1,
    summary: 'summary',
    evidence: [],
    ...overrides,
  };
}

function evidence(): Evidence {
  return { path: 'src/app.ts', line: 1, quote: 'export const x = 1;', content_sha256: fileHash };
}

function review(findings: Finding[]): Review {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: 'h'.repeat(40),
    pack_hash: 'p'.repeat(64),
    findings,
    verdict: { value: 'looks_good', event: 'comment' } as Review['verdict'],
  };
}

function baseOptions(pack?: ReviewPack) {
  return {
    headDir,
    author: 'octo',
    publisher: 'tecolote-review',
    ...(pack !== undefined ? { pack } : {}),
  };
}

async function errorFields(pack: ReviewPack, findings: Finding[]): Promise<string[]> {
  const report = await validateReview(review(findings), baseOptions(pack));
  expect(report.valid).toBe(false);
  return report.errors.map((e) => e.message);
}

describe('validateReview: regla de acknowledgment de salud del pack (F4 1.2)', () => {
  it('sin options.pack la regla no se aplica (validación local)', async () => {
    const pack = healthyPack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    const report = await validateReview(review([]), baseOptions());
    expect(report.valid).toBe(true);
    // el pack con fallo existe pero no se pasa: exención local
    expect(pack.ci.state).toBe(CiState.Failure);
  });

  it('pack sano con findings vacíos valida normal', async () => {
    const report = await validateReview(review([]), baseOptions(healthyPack()));
    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe('looks_good');
  });

  it('ci.failure sin acknowledgment ⇒ health_unacknowledged:ci.failure', async () => {
    const pack = healthyPack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    const messages = await errorFields(pack, []);
    expect(messages.some((m) => m.includes('health_unacknowledged:ci.failure'))).toBe(true);
  });

  it('ci.failure con important de origin ci ⇒ válida y looks_good_with_notes', async () => {
    const pack = healthyPack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    const report = await validateReview(
      review([finding({ severity: ReviewSeverity.Important, origin: FindingOrigin.Ci })]),
      baseOptions(pack),
    );
    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe('looks_good_with_notes');
    expect(report.event).toBe('comment');
  });

  it('ci.failure con blocker de origin ci (rule_id + evidencia válida) ⇒ válida', async () => {
    const pack = healthyPack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    const report = await validateReview(
      review([
        finding({
          severity: ReviewSeverity.Blocker,
          origin: FindingOrigin.Ci,
          rule_id: 'ci-failure',
          evidence: [evidence()],
        }),
      ]),
      baseOptions(pack),
    );
    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe('changes_required');
  });

  it('ci.failure con sólo un nit de origin ci NO satisface el acknowledgment blocking', async () => {
    const pack = healthyPack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    const messages = await errorFields(pack, [finding({ severity: ReviewSeverity.Nit })]);
    expect(messages.some((m) => m.includes('health_unacknowledged:ci.failure'))).toBe(true);
  });

  it('ci.pending con nit de origin ci ⇒ válida (looks_good)', async () => {
    const pack = healthyPack({ ci: { state: CiState.Pending, total_count: 1, statuses: [] } });
    const report = await validateReview(
      review([finding({ severity: ReviewSeverity.Nit, origin: FindingOrigin.Ci })]),
      baseOptions(pack),
    );
    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe('looks_good');
  });

  it('ci.pending sin acknowledgment ⇒ health_unacknowledged:ci.pending', async () => {
    const pack = healthyPack({ ci: { state: CiState.Pending, total_count: 0, statuses: [] } });
    const messages = await errorFields(pack, []);
    expect(messages.some((m) => m.includes('health_unacknowledged:ci.pending'))).toBe(true);
  });

  it('specs.unavailable con nit de origin spec ⇒ válida; sin él ⇒ error', async () => {
    const pack = healthyPack({
      specs: {
        has_openspec: true,
        status: CommandStatus.Ran,
        requirements: [],
        validation: { status: CommandStatus.Ran, exit_code: null, stdout: '', stderr: 'timeout' },
      },
    });
    expect((await errorFields(pack, [])).some((m) => m.includes('health_unacknowledged:specs.unavailable'))).toBe(
      true,
    );
    const ok = await validateReview(
      review([finding({ origin: FindingOrigin.Spec })]),
      baseOptions(pack),
    );
    expect(ok.valid).toBe(true);
  });

  it('specs.failed con important de origin spec ⇒ válida y looks_good_with_notes', async () => {
    const pack = healthyPack({
      specs: {
        has_openspec: true,
        status: CommandStatus.Ran,
        requirements: [],
        validation: { status: CommandStatus.Ran, exit_code: 1, stdout: '', stderr: 'fail' },
      },
    });
    const report = await validateReview(
      review([finding({ severity: ReviewSeverity.Important, origin: FindingOrigin.Spec })]),
      baseOptions(pack),
    );
    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe('looks_good_with_notes');
  });

  it('policy.invalid exige finding de origin policy', async () => {
    const base = healthyPack();
    const pack = healthyPack({ policy: { ...base.policy, status: PolicyStatus.Invalid, error: 'bad' } });
    expect((await errorFields(pack, [])).some((m) => m.includes('health_unacknowledged:policy.invalid'))).toBe(
      true,
    );
    const ok = await validateReview(
      review([finding({ origin: FindingOrigin.Policy })]),
      baseOptions(pack),
    );
    expect(ok.valid).toBe(true);
  });

  it('analyzers.degraded exige finding de origin tool', async () => {
    const pack = healthyPack({
      coverage: { analyzers: [{ tool: 'eslint', status: CoverageStatus.TimedOut, reason: 'timeout' }] },
    });
    expect((await errorFields(pack, [])).some((m) => m.includes('health_unacknowledged:analyzers.degraded'))).toBe(
      true,
    );
    const ok = await validateReview(
      review([finding({ origin: FindingOrigin.Tool })]),
      baseOptions(pack),
    );
    expect(ok.valid).toBe(true);
  });

  it('limits.truncated exige finding de origin agent', async () => {
    const pack = healthyPack({
      limits: { max_files: 80, max_diff_lines: 3000, truncated: true, omitted: ['src/b.ts'] },
    });
    expect((await errorFields(pack, [])).some((m) => m.includes('health_unacknowledged:limits.truncated'))).toBe(
      true,
    );
    const ok = await validateReview(
      review([finding({ origin: FindingOrigin.Agent })]),
      baseOptions(pack),
    );
    expect(ok.valid).toBe(true);
  });

  it('un error por cada hecho faltante', async () => {
    const pack = healthyPack({
      ci: { state: CiState.Failure, total_count: 1, statuses: [] },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: true, omitted: [] },
    });
    const messages = await errorFields(pack, []);
    expect(messages.filter((m) => m.includes('health_unacknowledged:'))).toHaveLength(2);
  });

  it('health.relax:ci.pending en policy.rules relaja el hecho attention', async () => {
    const base = healthyPack();
    const pack = healthyPack({
      ci: { state: CiState.Pending, total_count: 0, statuses: [] },
      policy: { ...base.policy, rules: ['health.relax:ci.pending'] },
    });
    const report = await validateReview(review([]), baseOptions(pack));
    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe('looks_good');
  });

  it('health.relax:ci.failure se ignora: un hecho blocking no se relaja', async () => {
    const base = healthyPack();
    const pack = healthyPack({
      ci: { state: CiState.Failure, total_count: 1, statuses: [] },
      policy: { ...base.policy, rules: ['health.relax:ci.failure'] },
    });
    const messages = await errorFields(pack, []);
    expect(messages.some((m) => m.includes('health_unacknowledged:ci.failure'))).toBe(true);
  });

  it('caso histórico #39: un pack con CI pending y un Review sin acknowledgment ya no produce looks_good', async () => {
    // Reproducción del hallazgo ARQ-4 (review #39 de tecolote: CI pending al revisar,
    // verdict looks_good). Con la regla el Review sin acknowledgment es inválido.
    const pack = healthyPack({ ci: { state: CiState.Pending, total_count: 1, statuses: [] } });
    const report = await validateReview(review([]), baseOptions(pack));
    expect(report.valid).toBe(false);
    expect(report.verdict).toBeNull();
    expect(report.errors.map((e) => e.message).some((m) => m.includes('health_unacknowledged:ci.pending'))).toBe(
      true,
    );

    // Con acknowledgment explícito (nit origin ci) sí valida, y el veredicto lo da la gate.
    const acked = await validateReview(
      review([finding({ severity: ReviewSeverity.Nit, origin: FindingOrigin.Ci })]),
      baseOptions(pack),
    );
    expect(acked.valid).toBe(true);
    expect(acked.verdict?.value).toBe('looks_good');
  });

  it('computeVerdict no cambia: la regla sólo agrega errores (finding blocker ⇒ request_changes)', async () => {
    const pack = healthyPack({ ci: { state: CiState.Failure, total_count: 1, statuses: [] } });
    const report = await validateReview(
      review([
        finding({
          severity: ReviewSeverity.Blocker,
          origin: FindingOrigin.Ci,
          rule_id: 'ci-failure',
          evidence: [evidence()],
        }),
      ]),
      baseOptions(pack),
    );
    expect(report.valid).toBe(true);
    expect(report.event).toBe('request_changes');
  });
});
