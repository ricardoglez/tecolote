import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '../../client.js';
import { validateReviewTool } from '../../tools/validate-review.js';

const { withWorktreeMock } = vi.hoisted(() => ({ withWorktreeMock: vi.fn() }));
vi.mock('../../review/worktree.js', () => ({ withWorktree: withWorktreeMock }));
import {
  FindingCategory,
  FindingOrigin,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type Evidence,
  type Finding,
  type Review,
} from '../../types/review.types.js';

const FILE_CONTENT = 'export const x = 1;\nexport const y = 2;\n';

let headDir: string;
let fileHash: string;

beforeAll(async () => {
  headDir = await mkdtemp(join(tmpdir(), 'tecolote-validate-tool-'));
  await mkdir(join(headDir, 'src'), { recursive: true });
  await writeFile(join(headDir, 'src', 'app.ts'), FILE_CONTENT, 'utf8');
  fileHash = createHash('sha256').update(FILE_CONTENT).digest('hex');
});

afterAll(async () => {
  await rm(headDir, { recursive: true, force: true });
});

function validEvidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    path: 'src/app.ts',
    line: 1,
    quote: 'export const x = 1;',
    content_sha256: fileHash,
    ...overrides,
  };
}

function validFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'F-1',
    severity: ReviewSeverity.Nit,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Tool,
    path: 'src/app.ts',
    start_line: 1,
    summary: 'summary',
    evidence: [],
    ...overrides,
  };
}

function validReview(overrides: Partial<Review> = {}): Review {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: 'h'.repeat(40),
    pack_hash: 'p'.repeat(64),
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
    ...overrides,
  };
}

/** Cliente fake que explota si se llama: el camino con `worktree_path` no usa red. */
function makeClient(): Client {
  return {
    getPR: vi.fn().mockRejectedValue(new Error('getPR should not be called')),
  } as unknown as Client;
}

const ARGS = { owner: 'octo', repo: 'test-repo', number: 7 };

describe('validateReviewTool (worktree_path)', () => {
  it('review válido ⇒ JSON con valid true, verdict y event de la gate', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review: validReview({
        findings: [
          validFinding({
            id: 'T-1',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Tool,
            rule_id: 'rule-x',
            evidence: [validEvidence()],
          }),
        ],
      }),
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.verdict).toBe(VerdictValue.ChangesRequired);
    expect(parsed.event).toBe(VerdictEvent.RequestChanges);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.assurance).toBe('local_only');
    expect(parsed.publishable).toBe(false);
    expect(parsed.warnings).toBeUndefined();
    expect(client.getPR).not.toHaveBeenCalled();
  });

  it('expected_head_sha con worktree_path ⇒ se ignora con warning', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      expected_head_sha: 'z'.repeat(40),
      review: validReview(),
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.assurance).toBe('local_only');
    expect(parsed.publishable).toBe(false);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain('worktree_path');
  });

  it('review inválido (falta pack_hash) ⇒ isError con texto pack_hash', async () => {
    const client = makeClient();
    const review = validReview();
    delete (review as Partial<Review>).pack_hash;

    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('pack_hash');
    expect(client.getPR).not.toHaveBeenCalled();
  });

  it('schema_version "99" ⇒ error nombrando schema_version/99', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review: validReview({ schema_version: '99' as unknown as ReviewSchemaVersion }),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('schema_version');
    expect(result.content[0].text).toContain('99');
  });

  it('finding inválido (severity) ⇒ error con finding id y severity', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review: validReview({ findings: [validFinding({ severity: 'critical' as never })] }),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('F-1');
    expect(result.content[0].text).toContain('severity');
  });

  it('finding inválido (origin) ⇒ error con finding id y origin', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review: validReview({ findings: [validFinding({ origin: 'llm' as never })] }),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('F-1');
    expect(result.content[0].text).toContain('origin');
  });

  it('evidencia citada correctamente pasa (valid, evidence valid true)', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review: validReview({
        findings: [
          validFinding({
            id: 'T-2',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Tool,
            rule_id: 'rule-x',
            evidence: [validEvidence()],
          }),
        ],
      }),
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.evidence).toHaveLength(1);
    expect(parsed.evidence[0].valid).toBe(true);
    expect(parsed.evidence[0].reason).toBeNull();
  });

  it('worktree_path sin author ⇒ isError nombrando author', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      review: validReview() as unknown as Record<string, unknown>,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('author');
    expect(client.getPR).not.toHaveBeenCalled();
  });

  it('blocker agent sin evidencia degrada a important en el output', async () => {
    const client = makeClient();
    const result = await validateReviewTool(client, {
      ...ARGS,
      worktree_path: headDir,
      author: 'octo',
      review: validReview({
        findings: [
          validFinding({
            id: 'A-1',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Agent,
            evidence: [],
          }),
        ],
      }),
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.findings[0].severity).toBe(ReviewSeverity.Important);
    expect(parsed.downgrades).toEqual([
      {
        finding_id: 'A-1',
        from: ReviewSeverity.Blocker,
        to: ReviewSeverity.Important,
        reason: expect.stringContaining('downgraded'),
      },
    ]);
    expect(parsed.verdict).toBe(VerdictValue.LooksGoodWithNotes);
    expect(parsed.event).toBe(VerdictEvent.Comment);
  });
});

describe('validateReviewTool (rama worktree automática)', () => {
  beforeEach(() => {
    withWorktreeMock.mockReset();
  });

  const HEAD = 'h'.repeat(40);
  const BASE = 'b'.repeat(40);
  const PACK_HASH = 'p'.repeat(64);

  function makePRClient(pr: unknown): Client {
    return {
      getPR: vi.fn().mockResolvedValue(pr),
      getCommitStatus: vi.fn().mockResolvedValue([]),
      getBaseUrl: () => 'https://gitea.example.com',
    } as unknown as Client;
  }

  const PR = {
    number: ARGS.number,
    head: { sha: HEAD },
    base: { sha: BASE },
    user: { login: 'octo' },
  };

  function fakeWorktree(): void {
    withWorktreeMock.mockImplementation(async (_options, fn) =>
      fn({
        path: headDir,
        baseSha: BASE,
        headSha: HEAD,
        mergeBase: 'm'.repeat(40),
        cleanup: async () => {},
      }),
    );
  }

  const buildPackOk = vi.fn().mockResolvedValue({
    pack_hash: PACK_HASH,
    ci: { state: 'success', total_count: 0, statuses: [] },
    specs: {
      has_openspec: false,
      status: 'ran',
      requirements: [],
      validation: { status: 'ran', exit_code: 0, stdout: '', stderr: '' },
    },
    policy: {
      status: 'valid',
      symbols: 'none',
      checks: [],
      rules: [],
      limits: { max_files: 80, max_diff_lines: 3000 },
    },
    coverage: { analyzers: [] },
    limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
  });

  it('ignora process.env: token, baseUrl y source salen de las opciones del composition root', async () => {
    const previous = { ...process.env };
    process.env.GITEA_TOKEN = 'env-poison';
    process.env.GITEA_BASE_URL = 'https://env-poison.example.com';
    try {
      const client = {
        getPR: vi.fn().mockResolvedValue(PR),
        getCommitStatus: vi.fn().mockResolvedValue([]),
      } as unknown as Client;
      fakeWorktree();
      const result = await validateReviewTool(
        client,
        { ...ARGS, review: validReview({ head_sha: HEAD, pack_hash: PACK_HASH }) },
        {
          buildPack: buildPackOk,
          token: 'injected-token',
          baseUrl: 'https://injected.example.com',
        },
      );
      expect(result.isError).toBeUndefined();
      expect(withWorktreeMock.mock.calls[0][0]).toMatchObject({
        token: 'injected-token',
        source: 'https://injected.example.com/octo/test-repo.git',
      });
      expect(buildPackOk.mock.calls[0][0]).toMatchObject({ token: 'injected-token' });
    } finally {
      process.env = previous;
      buildPackOk.mockClear();
    }
  });

  it('pack remoto con ci.failure sin acknowledgment ⇒ tool error health_unacknowledged:ci.failure', async () => {
    const client = makePRClient(PR);
    fakeWorktree();
    const failingPack = {
      pack_hash: PACK_HASH,
      ci: { state: 'failure', total_count: 1, statuses: [] },
      specs: {
        has_openspec: false,
        status: 'ran',
        requirements: [],
        validation: { status: 'ran', exit_code: 0, stdout: '', stderr: '' },
      },
      policy: {
        status: 'valid',
        symbols: 'none',
        checks: [],
        rules: [],
        limits: { max_files: 80, max_diff_lines: 3000 },
      },
      coverage: { analyzers: [] },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    };

    const result = await validateReviewTool(
      client,
      { ...ARGS, review: validReview({ head_sha: HEAD, pack_hash: PACK_HASH }) },
      { buildPack: vi.fn().mockResolvedValue(failingPack) },
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('health_unacknowledged:ci.failure');
  });

  it('pack remoto con ci.failure acknowledged con important origin ci ⇒ valid true', async () => {
    const client = makePRClient(PR);
    fakeWorktree();
    const failingPack = {
      pack_hash: PACK_HASH,
      ci: { state: 'failure', total_count: 1, statuses: [] },
      specs: {
        has_openspec: false,
        status: 'ran',
        requirements: [],
        validation: { status: 'ran', exit_code: 0, stdout: '', stderr: '' },
      },
      policy: {
        status: 'valid',
        symbols: 'none',
        checks: [],
        rules: [],
        limits: { max_files: 80, max_diff_lines: 3000 },
      },
      coverage: { analyzers: [] },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    };

    const result = await validateReviewTool(
      client,
      {
        ...ARGS,
        review: validReview({
          head_sha: HEAD,
          pack_hash: PACK_HASH,
          findings: [validFinding({ severity: ReviewSeverity.Important, origin: FindingOrigin.Ci })],
        }),
      },
      { buildPack: vi.fn().mockResolvedValue(failingPack) },
    );

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.verdict).toBe('looks_good_with_notes');
  });

  it('PR sin shas ⇒ tool error nombrando el campo faltante (no rechaza)', async () => {
    const client = makePRClient({ number: 42 });

    const result = await validateReviewTool(client, {
      ...ARGS,
      review: validReview(),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('head');
    expect(withWorktreeMock).not.toHaveBeenCalled();
  });

  it('withWorktree recibe prNumber y el pack se reconstruye en el mismo worktree', async () => {
    const client = makePRClient(PR);
    fakeWorktree();

    const result = await validateReviewTool(
      client,
      { ...ARGS, review: validReview({ head_sha: HEAD, pack_hash: PACK_HASH }) },
      { buildPack: buildPackOk, env: process.env },
    );

    expect(result.isError).toBeUndefined();
    expect(withWorktreeMock).toHaveBeenCalledTimes(1);
    expect(withWorktreeMock.mock.calls[0][0]).toMatchObject({
      headSha: HEAD,
      baseSha: BASE,
      prNumber: ARGS.number,
    });
    expect(buildPackOk).toHaveBeenCalledTimes(1);
    expect(buildPackOk.mock.calls[0][0]).toMatchObject({
      headDir,
      mergeBase: 'm'.repeat(40),
      repo: `${ARGS.owner}/${ARGS.repo}`,
      prNumber: ARGS.number,
      headSha: HEAD,
      baseSha: BASE,
      env: process.env,
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.assurance).toBeUndefined();
  });

  it('head movido: review.head_sha distinto del head real ⇒ tool error con ambos shas', async () => {
    const client = makePRClient(PR);
    fakeWorktree();

    const result = await validateReviewTool(
      client,
      { ...ARGS, review: validReview({ head_sha: 'a'.repeat(40), pack_hash: PACK_HASH }) },
      { buildPack: buildPackOk },
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('head_sha');
    expect(result.content[0].text).toContain('a'.repeat(40));
    expect(result.content[0].text).toContain(HEAD);
  });

  it('pack_hash distinto del pack reconstruido ⇒ tool error con ambos hashes', async () => {
    const client = makePRClient(PR);
    fakeWorktree();

    const result = await validateReviewTool(
      client,
      { ...ARGS, review: validReview({ head_sha: HEAD, pack_hash: 'q'.repeat(64) }) },
      { buildPack: buildPackOk },
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('pack_hash');
    expect(result.content[0].text).toContain('q'.repeat(64));
    expect(result.content[0].text).toContain(PACK_HASH);
  });

  it('expected_head_sha/expected_pack_hash en ruta remota ⇒ mismatch es tool error', async () => {
    const client = makePRClient(PR);
    fakeWorktree();

    const wrongHead = await validateReviewTool(
      client,
      {
        ...ARGS,
        review: validReview({ head_sha: HEAD, pack_hash: PACK_HASH }),
        expected_head_sha: 'x'.repeat(40),
      },
      { buildPack: buildPackOk },
    );
    expect(wrongHead.isError).toBe(true);
    expect(wrongHead.content[0].text).toContain('head_sha mismatch');

    const wrongPack = await validateReviewTool(
      client,
      {
        ...ARGS,
        review: validReview({ head_sha: HEAD, pack_hash: PACK_HASH }),
        expected_pack_hash: 'y'.repeat(64),
      },
      { buildPack: buildPackOk },
    );
    expect(wrongPack.isError).toBe(true);
    expect(wrongPack.content[0].text).toContain('pack_hash mismatch');
  });
});

describe('validateReviewTool (Review v2 contra el pack v2, F3 1.1)', () => {
  const HEAD = 'h'.repeat(40);
  const BASE = 'b'.repeat(40);
  const SOURCE_HASH = 's'.repeat(64);
  const EVIDENCE_HASH = 'e'.repeat(64);
  const MERGE_BASE = 'm'.repeat(40);

  const PR = {
    number: ARGS.number,
    head: { sha: HEAD },
    base: { sha: BASE },
    user: { login: 'octo' },
  };

  function makePRClient(): Client {
    return {
      getPR: vi.fn().mockResolvedValue(PR),
      getCommitStatus: vi.fn().mockResolvedValue([]),
      getBaseUrl: () => 'https://gitea.example.com',
    } as unknown as Client;
  }

  function fakeWorktree(): void {
    withWorktreeMock.mockReset();
    withWorktreeMock.mockImplementation(async (_options, fn) =>
      fn({
        path: headDir,
        baseSha: BASE,
        headSha: HEAD,
        mergeBase: MERGE_BASE,
        cleanup: async () => {},
      }),
    );
  }

  function v2Review(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      schema_version: ReviewSchemaVersion.V2,
      head_sha: HEAD,
      source_hash: SOURCE_HASH,
      evidence_hash: EVIDENCE_HASH,
      findings: [],
      ...overrides,
    };
  }

  it('construye el pack v2 y valida con el contexto v2 (sin expectedPackHash)', async () => {
    fakeWorktree();
    const buildPack = vi.fn().mockResolvedValue({
      source_hash: SOURCE_HASH,
      evidence_hash: EVIDENCE_HASH,
      diagnostics: [],
    });
    const validate = vi.fn(async () => ({
      valid: true,
      errors: [],
      review: {
        schema_version: ReviewSchemaVersion.V2,
        head_sha: HEAD,
        source_hash: SOURCE_HASH,
        evidence_hash: EVIDENCE_HASH,
        findings: [],
        verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
      },
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
      event: VerdictEvent.Comment,
    }));

    const result = await validateReviewTool(
      makePRClient(),
      { ...ARGS, review: v2Review() },
      { buildPack, validate, env: process.env, token: 'tok' },
    );

    expect(result.isError).toBeUndefined();
    expect(buildPack.mock.calls[0][0]).toMatchObject({ packVersion: 'v2', env: process.env, token: 'tok' });
    expect(validate.mock.calls[0][1]).toMatchObject({
      expectedHeadSha: HEAD,
      v2: {
        mergeBase: MERGE_BASE,
        diagnostics: [],
        expectedSourceHash: SOURCE_HASH,
        expectedEvidenceHash: EVIDENCE_HASH,
      },
    });
    expect(validate.mock.calls[0][1].expectedPackHash).toBeUndefined();
    expect(JSON.parse(result.content[0].text).valid).toBe(true);
  });

  it('v2: pack reconstruido con ci.failure sin acknowledged ⇒ tool error health_unacknowledged:ci.failure', async () => {
    fakeWorktree();
    const buildPack = vi.fn().mockResolvedValue({
      pack_version: 'v2',
      source_hash: SOURCE_HASH,
      evidence_hash: EVIDENCE_HASH,
      diagnostics: [],
      changed_files: [],
      ci: { state: 'failure', total_count: 1, statuses: [] },
      specs: {
        has_openspec: false,
        status: 'ran',
        requirements: [],
        validation: { status: 'ran', exit_code: 0, stdout: '', stderr: '' },
      },
      policy: {
        status: 'valid',
        symbols: 'none',
        checks: [],
        rules: [],
        limits: { max_files: 80, max_diff_lines: 3000 },
      },
      coverage: { analyzers: [] },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    });

    const result = await validateReviewTool(
      makePRClient(),
      { ...ARGS, review: v2Review() },
      { buildPack },
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('health_unacknowledged:ci.failure');
  });

  it('v2: pack reconstruido con ci.failure acknowledged (important origin ci) ⇒ valid true', async () => {
    fakeWorktree();
    const buildPack = vi.fn().mockResolvedValue({
      pack_version: 'v2',
      source_hash: SOURCE_HASH,
      evidence_hash: EVIDENCE_HASH,
      diagnostics: [],
      changed_files: [],
      ci: { state: 'failure', total_count: 1, statuses: [] },
      specs: {
        has_openspec: false,
        status: 'ran',
        requirements: [],
        validation: { status: 'ran', exit_code: 0, stdout: '', stderr: '' },
      },
      policy: {
        status: 'valid',
        symbols: 'none',
        checks: [],
        rules: [],
        limits: { max_files: 80, max_diff_lines: 3000 },
      },
      coverage: { analyzers: [] },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    });

    const result = await validateReviewTool(
      makePRClient(),
      {
        ...ARGS,
        review: v2Review({
          findings: [
            {
              id: 'F-1',
              severity: ReviewSeverity.Important,
              category: FindingCategory.Correctness,
              origin: FindingOrigin.Ci,
              path: 'src/app.ts',
              start_line: 1,
              summary: 'CI rojo',
              evidence: [
                {
                  path: 'src/app.ts',
                  line: 1,
                  quote: 'export const x = 1;',
                  content_sha256: fileHash,
                  side: 'new',
                },
              ],
            },
          ],
        }),
      },
      { buildPack },
    );

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.valid).toBe(true);
    expect(parsed.verdict).toBe('looks_good_with_notes');
  });

  it('v2 con source_hash que no coincide con el pack reconstruido ⇒ error con ambos hashes', async () => {
    fakeWorktree();
    const buildPack = vi.fn().mockResolvedValue({
      source_hash: SOURCE_HASH,
      evidence_hash: EVIDENCE_HASH,
      diagnostics: [],
    });

    const result = await validateReviewTool(
      makePRClient(),
      { ...ARGS, review: v2Review({ source_hash: 'x'.repeat(64) }) },
      { buildPack },
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('source_hash');
    expect(result.content[0].text).toContain('x'.repeat(64));
    expect(result.content[0].text).toContain(SOURCE_HASH);
  });

  it('expected_pack_hash con Review v2 ⇒ tool error (v2 no tiene pack_hash)', async () => {
    fakeWorktree();

    const result = await validateReviewTool(makePRClient(), {
      ...ARGS,
      review: v2Review(),
      expected_pack_hash: 'p'.repeat(64),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('expected_pack_hash');
    expect(withWorktreeMock).not.toHaveBeenCalled();
  });
});

describe('validateReviewTool: worktree por ReviewContext inyectado (F5 1.5, review 367 F-2)', () => {
  it('adquiere por el contexto con owner/repo/headSha y libera el lease aunque el pack falle', async () => {
    const ctx = {
      path: '/tmp/wt-ctx',
      baseSha: 'b'.repeat(40),
      headSha: 'h'.repeat(40),
      mergeBase: 'm'.repeat(40),
      cleanup: async () => {},
    };
    const dispose = vi.fn(async () => {});
    const acquire = vi.fn(async () => ({ worktree: ctx, dispose }));
    const client = {
      getPR: vi.fn(async () => ({
        number: 7,
        head: { sha: ctx.headSha },
        base: { sha: ctx.baseSha },
        user: { login: 'octo' },
      })),
      getCommitStatus: vi.fn(async () => []),
      getBaseUrl: () => 'https://gitea.example.com',
    };
    const result = await validateReviewTool(
      client as never,
      { owner: 'octo', repo: 'test-repo', number: 7, review: {} },
      {
        buildPack: async () => {
          throw new Error('pack boom');
        },
        reviewContext: { acquire } as never,
      },
    );
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire.mock.calls[0][0]).toMatchObject({
      owner: 'octo',
      repo: 'test-repo',
      headSha: ctx.headSha,
    });
    expect((acquire.mock.calls[0][0] as { worktree: unknown }).worktree).toMatchObject({
      baseSha: ctx.baseSha,
      headSha: ctx.headSha,
      prNumber: 7,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(true);
  });
});
