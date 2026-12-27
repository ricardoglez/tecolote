import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../errors.js';
import { preparePublication } from '../../review/publish.js';
import { renderReview } from '../../review/render.js';
import { publishValidatedReview } from '../../tools/publish-validated-review.js';
import { createPublicationStore } from '../../review/publication-store.js';
import { Client } from '../../client.js';
import {
  PUBLISH_VALIDATED_REVIEW_DESCRIPTION,
  PUBLISH_VALIDATED_REVIEW_NAME,
} from '../../types/tools/publish-validated-review.types.js';
import {
  ReviewEvent,
  ReviewState,
  type SubmitReviewOptions,
} from '../../types/client.types.js';
import {
  PublicationStatus,
  ReviewSchemaVersion,
  VerdictEvent,
  VerdictValue,
  type ValidationReport,
  type WorktreeContext,
} from '../../types/review.types.js';

const HEAD = 'a'.repeat(40);
const BASE = '0'.repeat(40);
const PACK_HASH = 'p'.repeat(64);

const PR = {
  number: 7,
  user: { login: 'octo' },
  head: { sha: HEAD },
  base: { sha: BASE },
};

const fakeCtx: WorktreeContext = {
  path: '/nonexistent/worktree',
  baseSha: BASE,
  headSha: HEAD,
  mergeBase: 'm'.repeat(40),
  cleanup: async () => {},
};

function v1Review(): Record<string, unknown> {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: HEAD,
    pack_hash: PACK_HASH,
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
  };
}

function report(overrides: Partial<ValidationReport> = {}): ValidationReport {
  return {
    valid: true,
    errors: [],
    review: {
      schema_version: ReviewSchemaVersion.V1,
      head_sha: HEAD,
      pack_hash: PACK_HASH,
      findings: [],
      verdict: {
        value: VerdictValue.ChangesRequired,
        event: VerdictEvent.RequestChanges,
        reasons: [],
      },
    },
    findings: [],
    evidence: [],
    downgrades: [],
    verdict: { value: VerdictValue.ChangesRequired, event: VerdictEvent.RequestChanges, reasons: [] },
    event: VerdictEvent.RequestChanges,
    ...overrides,
  };
}

function makeClient(overrides: Record<string, unknown> = {}) {
  const submitReview = vi.fn(async (_options: SubmitReviewOptions) => ({
    id: 99,
    state: ReviewState.RequestChanges,
    html_url: 'http://gitea.example.com/pr/7#review-99',
  }));
  const client = {
    getPR: vi.fn(async () => PR),
    getCommitStatus: vi.fn(async () => ({ state: 'success', total_count: 0, statuses: [] })),
    getAuthenticatedUser: vi.fn(async () => ({ login: 'tecolote-review' })),
    listPullReviews: vi.fn(async () => []),
    getBaseUrl: () => 'http://gitea.example.com',
    submitReview,
    ...overrides,
  } as unknown as Client;
  return { client, submitReview };
}

function baseDeps(validateReport: ValidationReport, overrides: Record<string, unknown> = {}) {
  return {
    withWorktree: async (_options: unknown, fn: (ctx: WorktreeContext) => Promise<unknown>) =>
      fn(fakeCtx),
    buildPack: async () => ({ pack_hash: PACK_HASH }),
    store: createPublicationStore(),
    prepare: (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => validateReport, render: renderReview }),
    ...overrides,
  } as never;
}

describe('publish_validated_review tool (F3 1.1)', () => {
  it('publica y devuelve el payload tipado con el evento de la gate', async () => {
    const { client, submitReview } = makeClient();

    const result = await publishValidatedReview(
      client,
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      baseDeps(report()),
    );

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({
      status: PublicationStatus.Submitted,
      review_id: 99,
      state: ReviewState.RequestChanges,
      event: VerdictEvent.RequestChanges,
      verdict: VerdictValue.ChangesRequired,
      idempotency_key: expect.any(String),
      source_hash: PACK_HASH,
      reasons: [],
    });
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(submitReview.mock.calls[0][0].event).toBe(ReviewEvent.RequestChanges);
    expect(submitReview.mock.calls[0][0].commit_id).toBe(HEAD);
  });

  it('review inválida ⇒ isError con los errores de validación y cero POST', async () => {
    const { client, submitReview } = makeClient();
    const invalid = report({
      valid: false,
      errors: [{ field: 'findings[F-1].severity', finding_id: 'F-1', message: 'bad severity' }],
      review: null,
      verdict: null,
      event: null,
    });

    const result = await publishValidatedReview(
      client,
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      baseDeps(invalid),
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('F-1.severity: bad severity');
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('PR inexistente ⇒ isError con mensaje not found', async () => {
    const { client, submitReview } = makeClient({
      getPR: vi.fn(async () => {
        throw new NotFoundError('http://gitea.example.com/api/v1/repos/octo/tecolote-sandbox/pulls/7');
      }),
    });

    const result = await publishValidatedReview(
      client,
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      baseDeps(report()),
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text.toLowerCase()).toContain('not found');
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('la descripción cubre lo implementado en 1.1/1.2 (nunca aprueba, read:user, idempotencia y force)', () => {
    expect(PUBLISH_VALIDATED_REVIEW_NAME).toBe('publish_validated_review');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('Never approves');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('Validated publication path');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('reconciles');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('cannot carry event, commit_id, worktree_path or publisher');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('read:user');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('already_published');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('force skips');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('stays frozen with the source identity');
    expect(PUBLISH_VALIDATED_REVIEW_DESCRIPTION).toContain('evidence_changed');
  });
});
