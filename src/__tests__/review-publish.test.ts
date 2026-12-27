import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ValidationError } from '../errors.js';
import { computeVerdict } from '../review/gate.js';
import { preparePublication, publishReview, toReviewComment } from '../review/publish.js';
import { renderReview } from '../review/render.js';
import { validateReview } from '../review/validate.js';
import { ReviewEvent, ReviewState, type SubmitReviewOptions } from '../types/client.types.js';
import {
  FindingCategory,
  FindingOrigin,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type Evidence,
  type Finding,
  type PublishReviewOptions,
  type Review,
  type ReviewPack,
  type ReviewPublisherClient,
} from '../types/review.types.js';

const FILE_CONTENT = 'export const x = 1;\nexport const y = 2;\n';

let headDir: string;
let fileHash: string;

beforeAll(async () => {
  headDir = await mkdtemp(join(tmpdir(), 'tecolote-publish-'));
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

function finding(overrides: Partial<Finding> = {}): Finding {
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

function review(overrides: Partial<Review> = {}): Review {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: 'h'.repeat(40),
    pack_hash: 'p'.repeat(64),
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
    ...overrides,
  };
}

function makeClient(): {
  client: ReviewPublisherClient;
  submitReview: ReturnType<typeof vi.fn>;
} {
  const submitReview = vi.fn().mockResolvedValue({
    id: 1,
    state: ReviewState.RequestChanges,
    html_url: 'https://gitea.example.com/x',
  });
  return { client: { submitReview }, submitReview };
}

function baseOptions(reviewValue: unknown): PublishReviewOptions {
  return {
    owner: 'octo',
    repo: 'test-repo',
    number: 7,
    review: reviewValue,
    headDir,
    author: 'octo',
    publisher: 'tecolote-review',
  };
}

const blockerFinding = (): Finding =>
  finding({
    id: 'B-1',
    severity: ReviewSeverity.Blocker,
    origin: FindingOrigin.Tool,
    rule_id: 'rule-x',
    evidence: [validEvidence()],
  });

describe('publishReview', () => {
  it('review válido con blocker (autor != publisher) ⇒ submitReview con RequestChanges y body/comments del renderer', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({ findings: [blockerFinding()] });
    const validation = await validateReview(reviewInput, {
      headDir,
      author: 'octo',
      publisher: 'tecolote-review',
    });
    const expected = renderReview(validation.review!);

    const result = await publishReview(client, baseOptions(reviewInput));

    expect(result.submitted).toBe(true);
    expect(result.event).toBe(VerdictEvent.RequestChanges);
    expect(result.body).toBe(expected.body);
    expect(result.inline_comments).toEqual(expected.inline_comments);

    expect(submitReview).toHaveBeenCalledTimes(1);
    const call = submitReview.mock.calls[0][0] as SubmitReviewOptions;
    expect(call.event).toBe(ReviewEvent.RequestChanges);
    expect(call.commit_id).toBe(reviewInput.head_sha);
    expect(call.body).toBe(expected.body);
    expect(call.comments).toEqual(
      expected.inline_comments.map((c) => ({ path: c.path, body: c.body, line: c.line })),
    );
  });

  it('review válido sin blockers ⇒ event Comment', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({
      findings: [finding({ id: 'I-1', severity: ReviewSeverity.Important })],
    });

    const result = await publishReview(client, baseOptions(reviewInput));

    expect(result.submitted).toBe(true);
    expect(result.event).toBe(VerdictEvent.Comment);
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect((submitReview.mock.calls[0][0] as SubmitReviewOptions).event).toBe(
      ReviewEvent.Comment,
    );
  });

  it('review inválido (blocker tool sin rule_id) ⇒ submitted false y submitReview no llamado', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({
      findings: [
        finding({
          id: 'B-1',
          severity: ReviewSeverity.Blocker,
          origin: FindingOrigin.Tool,
          evidence: [validEvidence()],
        }),
      ],
    });

    const result = await publishReview(client, baseOptions(reviewInput));

    expect(result.submitted).toBe(false);
    expect(result.validation.valid).toBe(false);
    expect(result.validation.errors.some((e) => e.field.includes('rule_id'))).toBe(true);
    expect(result.validation.errors.some((e) => e.finding_id === 'B-1')).toBe(true);
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('review con evidencia inválida en blocker tool ⇒ submitted false y submitReview no llamado', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({
      findings: [
        finding({
          id: 'B-2',
          severity: ReviewSeverity.Blocker,
          origin: FindingOrigin.Tool,
          rule_id: 'rule-x',
          evidence: [validEvidence({ quote: 'wrong quote' })],
        }),
      ],
    });

    const result = await publishReview(client, baseOptions(reviewInput));

    expect(result.submitted).toBe(false);
    expect(result.validation.valid).toBe(false);
    expect(result.validation.errors.some((e) => e.finding_id === 'B-2')).toBe(true);
    expect(submitReview).not.toHaveBeenCalled();
  });

  it.each(['approve', 'Approve', 'APPROVE', 'bogus'])(
    'requestedEvent %s ⇒ ValidationError y submitReview no llamado',
    async (requestedEvent) => {
      const { client, submitReview } = makeClient();
      const reviewInput = review({ findings: [blockerFinding()] });

      await expect(
        publishReview(client, { ...baseOptions(reviewInput), requestedEvent }),
      ).rejects.toThrow(ValidationError);
      expect(submitReview).not.toHaveBeenCalled();
    },
  );

  it('rechaza approve nombrando event/approve', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({ findings: [blockerFinding()] });

    await expect(
      publishReview(client, { ...baseOptions(reviewInput), requestedEvent: 'approve' }),
    ).rejects.toThrow(/event: approve is not allowed/);
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('comments de un nit no se envían (sólo blocker/important inline)', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({
      findings: [
        blockerFinding(),
        finding({ id: 'NI', severity: ReviewSeverity.Nit, path: 'src/nit.ts', start_line: 2 }),
      ],
    });

    const result = await publishReview(client, baseOptions(reviewInput));

    expect(result.submitted).toBe(true);
    const call = submitReview.mock.calls[0][0] as SubmitReviewOptions;
    expect(call.comments).toHaveLength(1);
    expect(call.comments?.[0].path).toBe('src/app.ts');
    expect(call.comments?.map((c) => c.path)).not.toContain('src/nit.ts');
  });

  it('event publicado coincide con computeVerdict, no con el declarado en el Review', async () => {
    const { client, submitReview } = makeClient();
    // El Review declara looks_good + comment, pero hay un blocker tool ⇒ la gate
    // debe publicar request_changes (autor != publisher).
    const reviewInput = review({
      findings: [blockerFinding()],
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
    });

    const gateVerdict = computeVerdict(reviewInput.findings, 'octo', 'tecolote-review');
    expect(gateVerdict.event).toBe(VerdictEvent.RequestChanges);

    const result = await publishReview(client, baseOptions(reviewInput));

    expect(result.submitted).toBe(true);
    expect(result.event).toBe(gateVerdict.event);
    expect((submitReview.mock.calls[0][0] as SubmitReviewOptions).event).toBe(
      ReviewEvent.RequestChanges,
    );
  });

  it('review.head_sha distinto de expectedHeadSha ⇒ submitted false y no publica', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({ findings: [blockerFinding()] });

    const result = await publishReview(client, {
      ...baseOptions(reviewInput),
      expectedHeadSha: 'x'.repeat(40),
    });

    expect(result.submitted).toBe(false);
    expect(result.validation.valid).toBe(false);
    expect(result.validation.errors[0].field).toBe('head_sha');
    expect(result.validation.errors[0].message).toContain('review is for');
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('commit_id distinto de review.head_sha ⇒ ValidationError y no publica', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({ findings: [blockerFinding()] });

    await expect(
      publishReview(client, { ...baseOptions(reviewInput), commit_id: 'z'.repeat(40) }),
    ).rejects.toThrow(/commit_id: .*does not match review head_sha/);
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('commit_id igual a review.head_sha se acepta y se envía anclado a ese commit', async () => {
    const { client, submitReview } = makeClient();
    const reviewInput = review({ findings: [blockerFinding()] });

    const result = await publishReview(client, {
      ...baseOptions(reviewInput),
      commit_id: reviewInput.head_sha,
      expectedHeadSha: reviewInput.head_sha,
      expectedPackHash: reviewInput.pack_hash,
    });

    expect(result.submitted).toBe(true);
    expect((submitReview.mock.calls[0][0] as SubmitReviewOptions).commit_id).toBe(
      reviewInput.head_sha,
    );
  });

  it('toReviewComment: v1 (sin side) y side new anclan por line; side old ancla por old_line (review 294 F-1)', () => {
    expect(toReviewComment({ path: 'src/a.ts', line: 7, body: 'b' })).toEqual({
      path: 'src/a.ts',
      line: 7,
      body: 'b',
    });
    expect(toReviewComment({ path: 'src/a.ts', line: 7, body: 'b', side: 'new' })).toEqual({
      path: 'src/a.ts',
      line: 7,
      body: 'b',
    });
    const oldComment = toReviewComment({ path: 'src/a.ts', line: 7, body: 'b', side: 'old' });
    expect(oldComment).toEqual({ path: 'src/a.ts', old_line: 7, body: 'b' });
    expect('line' in oldComment).toBe(false);
  });

  it('propaga el contexto v2 a validateReview, el diff/validaciones a renderReview y el bodySuffix al POST (F3 1.1)', async () => {
    const submitReview = vi.fn(async (_opts: SubmitReviewOptions) => ({
      id: 5,
      state: ReviewState.Comment,
      html_url: 'http://gitea.example.com/pr/1#review-5',
    }));
    const client = { submitReview } as unknown as ReviewPublisherClient;
    const v2Context = {
      mergeBase: 'm'.repeat(40),
      diagnostics: [],
      expectedSourceHash: 's'.repeat(64),
      expectedEvidenceHash: 'e'.repeat(64),
    };
    const validate = vi.fn(async (_review: unknown, _options: unknown) => ({
      valid: true,
      errors: [],
      review: {
        schema_version: ReviewSchemaVersion.V2,
        head_sha: 'h'.repeat(40),
        source_hash: 's'.repeat(64),
        evidence_hash: 'e'.repeat(64),
        findings: [],
        verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
      },
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
      event: VerdictEvent.Comment,
    }));
    const render = vi.fn((_review: unknown, _options: unknown) => ({ body: 'BODY', inline_comments: [] }));

    const result = await publishReview(
      client,
      {
        owner: 'octo',
        repo: 'tecolote-sandbox',
        number: 1,
        review: { schema_version: '2' },
        headDir,
        author: 'octo',
        publisher: 'tecolote-review',
        v2: v2Context,
        changedFiles: [],
        bodySuffix: '\n\n<!-- tecolote-review:KEY -->\n',
      },
      { validate: validate as never, render: render as never },
    );

    expect(validate.mock.calls[0][1]).toMatchObject({ v2: v2Context });
    expect(render.mock.calls[0][1]).toMatchObject({ changedFiles: [], evidenceValidations: [] });
    expect(submitReview.mock.calls[0][0].body).toBe('BODY\n\n<!-- tecolote-review:KEY -->\n');
    expect(result.body).toBe('BODY\n\n<!-- tecolote-review:KEY -->\n');
    expect(result.submitted).toBe(true);
  });
});

describe('preparePublication: regla de salud del pack (F4 1.2)', () => {
  function healthPack(ciState: 'success' | 'failure'): ReviewPack {
    return {
      schema_version: 1,
      pack_version: 1 as ReviewPack['pack_version'],
      repo: 'octo/test-repo',
      pr_number: 7,
      head_sha: 'h'.repeat(40),
      base_sha: 'b'.repeat(40),
      merge_base: 'b'.repeat(40),
      changed_files: [],
      specs: {
        has_openspec: false,
        status: 'ran' as ReviewPack['specs']['status'],
        requirements: [],
        validation: { status: 'ran' as ReviewPack['specs']['validation']['status'], exit_code: 0, stdout: '', stderr: '' },
      },
      ci: { state: ciState as ReviewPack['ci']['state'], total_count: 1, statuses: [] },
      policy: {
        status: 'valid' as ReviewPack['policy']['status'],
        symbols: 'none' as ReviewPack['policy']['symbols'],
        checks: [],
        rules: [],
        limits: { max_files: 80, max_diff_lines: 3000 },
      },
      limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
      coverage: { analyzers: [] },
      symbols: { status: 'skipped' as ReviewPack['symbols']['status'], provider: null, confidence: null, reason: null },
      diagnostics: [],
      pack_hash: 'p'.repeat(64),
    };
  }

  it('options.pack con ci.failure sin acknowledged ⇒ validation.valid false y sin prepared', async () => {
    const opts = { ...baseOptions(review()), pack: healthPack('failure') };
    const result = await preparePublication(opts);
    expect(result.validation.valid).toBe(false);
    expect(result.prepared).toBeUndefined();
    expect(result.validation.errors.some((e) => e.message.includes('health_unacknowledged:ci.failure'))).toBe(true);
  });

  it('sin sealBaseUrl no lee TECOLOTE_SEAL_BASE_URL del entorno (renderer por defecto)', async () => {
    const previous = process.env.TECOLOTE_SEAL_BASE_URL;
    process.env.TECOLOTE_SEAL_BASE_URL = 'https://env-poison.example.com/assets';
    try {
      const result = await preparePublication({ ...baseOptions(review()), pack: healthPack('success') });
      expect(result.validation.valid).toBe(true);
      const body = result.prepared?.rendered.body ?? '';
      expect(body).not.toContain('https://env-poison.example.com');
      expect(body).toContain('seal-looks-good.svg');
    } finally {
      if (previous === undefined) delete process.env.TECOLOTE_SEAL_BASE_URL;
      else process.env.TECOLOTE_SEAL_BASE_URL = previous;
    }
  });

  it('options.pack sano ⇒ prepared con el evento de la gate', async () => {
    const opts = { ...baseOptions(review()), pack: healthPack('success') };
    const result = await preparePublication(opts);
    expect(result.validation.valid).toBe(true);
    expect(result.prepared).toBeDefined();
    expect(result.prepared?.event).toBe(VerdictEvent.Comment);
  });
});
