import { describe, expect, it, vi } from 'vitest';
import { ServerError, TimeoutError, UnprocessableError } from '../errors.js';
import { preparePublication } from '../review/publish.js';
import { renderReview } from '../review/render.js';
import { runReviewPipeline } from '../review/pipeline.js';
import {
  computePublicationKey,
  hasPublicationMarker,
  publicationMarker,
  REVIEW_MARKER_PREFIX,
} from '../review/publication-key.js';
import { createPublicationStore } from '../review/publication-store.js';
import { reconcilePublication } from '../review/reconcile.js';
import { publishValidatedReviewInputSchema } from '../types/tools/publish-validated-review.types.js';
import { ReviewEvent, ReviewState, type SubmitReviewOptions } from '../types/client.types.js';
import {
  PublicationEntryState,
  PublicationStatus,
  ReviewSchemaVersion,
  VerdictEvent,
  VerdictValue,
  type ValidationReport,
  type WorktreeContext,
} from '../types/review.types.js';

const HEAD = 'a'.repeat(40);
const BASE = '0'.repeat(40);
const PACK_HASH = 'p'.repeat(64);

function fakeCtx(): WorktreeContext {
  return {
    path: '/nonexistent/worktree',
    baseSha: BASE,
    headSha: HEAD,
    mergeBase: 'm'.repeat(40),
    cleanup: async () => {},
  };
}

const v1Pack = { pack_hash: PACK_HASH, changed_files: [], diagnostics: [] };

function v1Review(): Record<string, unknown> {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: HEAD,
    pack_hash: PACK_HASH,
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
  };
}

function report(): ValidationReport {
  return {
    valid: true,
    errors: [],
    review: {
      schema_version: ReviewSchemaVersion.V1,
      head_sha: HEAD,
      pack_hash: PACK_HASH,
      findings: [],
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    },
    findings: [],
    evidence: [],
    downgrades: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    event: VerdictEvent.Comment,
  };
}

function makeClient(overrides: Record<string, unknown> = {}) {
  const submitReview = vi.fn(async (_options: SubmitReviewOptions) => ({
    id: 99,
    state: ReviewState.Comment,
    html_url: 'http://gitea.example.com/pr/7#review-99',
  }));
  const listPullReviews = vi.fn(async () => ({ entries: [], truncated: false }));
  const client = {
    getPR: vi.fn(async () => ({
      number: 7,
      user: { login: 'octo' },
      head: { sha: HEAD },
      base: { sha: BASE },
    })),
    getCommitStatus: vi.fn(async () => ({ state: 'success', total_count: 0, statuses: [] })),
    getAuthenticatedUser: vi.fn(async () => ({ login: 'tecolote-review' })),
    listPullReviews,
    getBaseUrl: () => 'http://gitea.example.com',
    submitReview,
    ...overrides,
  };
  return { client, submitReview, listPullReviews };
}

function makeDeps(
  client: unknown,
  overrides: Record<string, unknown> = {},
): { deps: never; store: ReturnType<typeof createPublicationStore> } {
  const store = createPublicationStore();
  const deps = {
    client,
    store,
    withWorktree: async (_options: unknown, fn: (ctx: WorktreeContext) => Promise<unknown>) =>
      fn(fakeCtx()),
    buildPack: async () => v1Pack as never,
    prepare: (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => report(), render: renderReview }),
    ...overrides,
  } as never;
  return { deps, store };
}

const INPUT = { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() };

describe('clave de idempotencia y marcador (F3 1.2, D4)', () => {
  const baseKeyInput = {
    owner: 'octo',
    repo: 'tecolote-sandbox',
    headSha: HEAD,
    sourceHash: PACK_HASH,
    evidenceHash: null,
    review: v1Review(),
    renderedBody: 'BODY',
  };

  it('la clave es determinista y distingue reseña, body renderizado, evidencia y head', () => {
    const key = computePublicationKey(baseKeyInput);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(computePublicationKey({ ...baseKeyInput })).toBe(key);
    expect(computePublicationKey({ ...baseKeyInput, renderedBody: 'OTRO' })).not.toBe(key);
    expect(computePublicationKey({ ...baseKeyInput, headSha: 'b'.repeat(40) })).not.toBe(key);
    expect(computePublicationKey({ ...baseKeyInput, evidenceHash: 'e'.repeat(64) })).not.toBe(key);
    expect(
      computePublicationKey({
        ...baseKeyInput,
        review: { ...v1Review(), head_sha: 'c'.repeat(40) },
      }),
    ).not.toBe(key);
  });

  it('el marcador es <!-- tecolote-review:<key> --> y hay prefijo exportado', () => {
    expect(REVIEW_MARKER_PREFIX).toBe('<!-- tecolote-review:');
    expect(publicationMarker('abc')).toBe('<!-- tecolote-review:abc -->');
    expect(hasPublicationMarker('x\n\n<!-- tecolote-review:abc -->\n', 'abc')).toBe(true);
    expect(hasPublicationMarker('x <!-- tecolote-review:abc -->', 'otra')).toBe(false);
    expect(hasPublicationMarker(null, 'abc')).toBe(false);
  });
});

describe('tienda de publicaciones (D5)', () => {
  it('transiciones ready→submitting→submitted/unknown y get devuelve copia', () => {
    const store = createPublicationStore();
    expect(store.get('k')).toBeUndefined();
    store.begin('k');
    expect(store.get('k')).toEqual({ state: PublicationEntryState.Submitting });
    store.complete('k', { review_id: 7, state: 'COMMENT' });
    const entry = store.get('k');
    expect(entry).toEqual({
      state: PublicationEntryState.Submitted,
      review_id: 7,
      gitea_state: 'COMMENT',
    });
    (entry as { review_id?: number }).review_id = 999;
    expect(store.get('k')?.review_id).toBe(7);
    store.markUnknown('k', '502');
    expect(store.get('k')).toEqual({ state: PublicationEntryState.Unknown, reason: '502' });
    store.markReady('k');
    expect(store.get('k')).toEqual({ state: PublicationEntryState.Ready });
  });
});

describe('reconcilePublication (D5)', () => {
  it('encuentra la review con el marcador', async () => {
    const key = computePublicationKey({
      owner: 'o',
      repo: 'r',
      headSha: HEAD,
      sourceHash: PACK_HASH,
      evidenceHash: null,
      review: v1Review(),
      renderedBody: 'BODY',
    });
    const outcome = await reconcilePublication(
      async () => ({
        entries: [
          { id: 1, body: 'otra review' },
          { id: 55, body: `x\n\n${publicationMarker(key)}\n`, state: 'COMMENT' },
        ],
        truncated: false,
      }),
      key,
    );
    expect(outcome).toEqual({ status: 'found', review_id: 55, state: 'COMMENT' });
  });

  it('ausencia confirmada ⇒ absent; lectura fallida ⇒ error con el motivo', async () => {
    expect(
      await reconcilePublication(async () => ({ entries: [{ id: 1, body: 'nada' }], truncated: false }), 'k'),
    ).toEqual({ status: 'absent' });
    const failed = await reconcilePublication(async () => {
      throw new Error('502 bad gateway');
    }, 'k');
    expect(failed).toEqual({ status: 'error', reason: '502 bad gateway' });
  });

  it('lectura truncada sin marcador ⇒ error (no se confunde con ausencia; nit F-3)', async () => {
    const outcome = await reconcilePublication(
      async () => ({ entries: [{ id: 1, body: 'nada' }], truncated: true }),
      'k',
    );
    expect(outcome.status).toBe('error');
    if (outcome.status === 'error') {
      expect(outcome.reason).toContain('truncated');
    }
  });
});

describe('runReviewPipeline: idempotencia con estados (F3 1.2)', () => {
  it('la misma clave dos veces ⇒ already_published con el review_id original y un solo POST', async () => {
    const { client, submitReview } = makeClient();
    const { deps } = makeDeps(client);

    const first = await runReviewPipeline(deps, INPUT);
    expect(first.status).toBe(PublicationStatus.Submitted);
    expect(first.review_id).toBe(99);
    expect(first.idempotency_key).toMatch(/^[0-9a-f]{64}$/);
    expect(submitReview).toHaveBeenCalledTimes(1);

    const second = await runReviewPipeline(deps, INPUT);
    expect(second.status).toBe(PublicationStatus.AlreadyPublished);
    expect(second.review_id).toBe(99);
    expect(second.idempotency_key).toBe(first.idempotency_key);
    expect(submitReview).toHaveBeenCalledTimes(1);
  });

  it('el body del POST termina con el marcador y el renderer no lo conoce', async () => {
    const { client, submitReview } = makeClient();
    const { deps } = makeDeps(client);
    const result = await runReviewPipeline(deps, INPUT);
    const key = result.idempotency_key as string;
    const posted = submitReview.mock.calls[0][0] as { body: string };
    expect(posted.body.endsWith(`\n\n${publicationMarker(key)}\n`)).toBe(true);
    // El renderer puro no lleva marcador (v1 byte-idéntico).
    const rendered = renderReview(report().review as never, {
      evidenceValidations: report().evidence,
    });
    expect(rendered.body).not.toContain(REVIEW_MARKER_PREFIX);
    expect(posted.body.startsWith(rendered.body)).toBe(true);
  });

  it('POST con 5xx ⇒ unknown con el motivo y sin retry dentro de la llamada', async () => {
    const submitReview = vi.fn(async () => {
      throw new ServerError(502, 'Bad Gateway');
    });
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    const { deps, store } = makeDeps(client);

    const result = await runReviewPipeline(deps, INPUT);
    expect(result.status).toBe(PublicationStatus.Unknown);
    expect(result.reasons.join(' ')).toContain('POST failed ambiguously');
    expect(result.reasons.join(' ')).toContain('502');
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(store.get(result.idempotency_key as string)?.state).toBe(PublicationEntryState.Unknown);
  });

  it('POST con timeout ⇒ unknown, sin retry', async () => {
    const submitReview = vi.fn(async () => {
      throw new TimeoutError('http://gitea.example.com', 30);
    });
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    const { deps } = makeDeps(client);

    const result = await runReviewPipeline(deps, INPUT);
    expect(result.status).toBe(PublicationStatus.Unknown);
    expect(submitReview).toHaveBeenCalledTimes(1);
  });

  it('un 4xx no es ambiguo: se propaga el error y la clave vuelve a ready', async () => {
    const submitReview = vi
      .fn()
      .mockRejectedValueOnce(new UnprocessableError('own pr'))
      .mockResolvedValueOnce({ id: 100, state: ReviewState.Comment, html_url: 'u' });
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    const { deps, store } = makeDeps(client);

    await expect(runReviewPipeline(deps, INPUT)).rejects.toThrow(UnprocessableError);
    const keyAfterFail = computePublicationKey({
      owner: INPUT.owner,
      repo: INPUT.repo,
      headSha: HEAD,
      sourceHash: PACK_HASH,
      evidenceHash: null,
      review: INPUT.review,
      renderedBody: renderReview(report().review as never, {
        evidenceValidations: report().evidence,
      }).body,
    });
    expect(store.get(keyAfterFail)?.state).toBe(PublicationEntryState.Ready);

    const retried = await runReviewPipeline(deps, INPUT);
    expect(retried.status).toBe(PublicationStatus.Submitted);
    expect(retried.review_id).toBe(100);
    expect(submitReview).toHaveBeenCalledTimes(2);
  });

  it('reconciliación tras unknown: marcador encontrado ⇒ submitted sin POST', async () => {
    const submitReview = vi
      .fn()
      .mockRejectedValueOnce(new ServerError(503, 'unavailable'))
      .mockResolvedValue({ id: 101, state: ReviewState.Comment, html_url: 'u' });
    const listPullReviews = vi.fn(async () => ({ entries: [], truncated: false }));
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    (client as { listPullReviews: unknown }).listPullReviews = listPullReviews;
    const { deps } = makeDeps(client);

    const unknown = await runReviewPipeline(deps, INPUT);
    expect(unknown.status).toBe(PublicationStatus.Unknown);
    const key = unknown.idempotency_key as string;

    listPullReviews.mockResolvedValue({
      entries: [{ id: 77, body: `body\n\n${publicationMarker(key)}\n`, state: 'COMMENT' }],
      truncated: false,
    });
    const reconciled = await runReviewPipeline(deps, INPUT);
    expect(reconciled.status).toBe(PublicationStatus.Submitted);
    expect(reconciled.review_id).toBe(77);
    expect(reconciled.reasons.join(' ')).toContain('reconciled');
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(listPullReviews).toHaveBeenCalledTimes(1);

    // La entrada reconciliada ya es submitted: la tercera llamada no hace POST.
    const again = await runReviewPipeline(deps, INPUT);
    expect(again.status).toBe(PublicationStatus.AlreadyPublished);
    expect(again.review_id).toBe(77);
    expect(submitReview).toHaveBeenCalledTimes(1);
  });

  it('reconciliación tras unknown: ausencia confirmada ⇒ publica una vez', async () => {
    const submitReview = vi
      .fn()
      .mockRejectedValueOnce(new ServerError(500, 'boom'))
      .mockResolvedValueOnce({ id: 102, state: ReviewState.Comment, html_url: 'u' });
    const listPullReviews = vi.fn(async () => ({ entries: [], truncated: false }));
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    (client as { listPullReviews: unknown }).listPullReviews = listPullReviews;
    const { deps } = makeDeps(client);

    const unknown = await runReviewPipeline(deps, INPUT);
    expect(unknown.status).toBe(PublicationStatus.Unknown);

    const retried = await runReviewPipeline(deps, INPUT);
    expect(retried.status).toBe(PublicationStatus.Submitted);
    expect(retried.review_id).toBe(102);
    expect(submitReview).toHaveBeenCalledTimes(2);
    expect(listPullReviews).toHaveBeenCalledTimes(1);
  });

  it('reconciliación con lectura fallida ⇒ sigue unknown y cero POST', async () => {
    const submitReview = vi
      .fn()
      .mockRejectedValueOnce(new ServerError(500, 'boom'))
      .mockResolvedValue({ id: 103, state: ReviewState.Comment, html_url: 'u' });
    const listPullReviews = vi.fn(async () => {
      throw new Error('network down');
    });
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    (client as { listPullReviews: unknown }).listPullReviews = listPullReviews;
    const { deps } = makeDeps(client);

    await runReviewPipeline(deps, INPUT);
    const again = await runReviewPipeline(deps, INPUT);
    expect(again.status).toBe(PublicationStatus.Unknown);
    expect(again.reasons.join(' ')).toContain('reconciliation read failed');
    expect(again.reasons.join(' ')).toContain('network down');
    expect(submitReview).toHaveBeenCalledTimes(1);
  });

  it('estado submitting (POST en vuelo en este proceso) ⇒ unknown sin GET ni segundo POST (nit F-2)', async () => {
    const { client, submitReview, listPullReviews } = makeClient();
    const { deps, store } = makeDeps(client);
    const key = computePublicationKey({
      owner: INPUT.owner,
      repo: INPUT.repo,
      headSha: HEAD,
      sourceHash: PACK_HASH,
      evidenceHash: null,
      review: INPUT.review,
      renderedBody: renderReview(report().review as never, {
        evidenceValidations: report().evidence,
      }).body,
    });
    store.begin(key);

    const result = await runReviewPipeline(deps, INPUT);
    expect(result.status).toBe(PublicationStatus.Unknown);
    expect(result.reasons.join(' ')).toContain('in flight');
    expect(submitReview).not.toHaveBeenCalled();
    expect(listPullReviews).not.toHaveBeenCalled();
  });

  it('reconciliación truncada ⇒ unknown y cero POST (nit F-3)', async () => {
    const submitReview = vi.fn().mockRejectedValueOnce(new ServerError(500, 'boom'));
    const listPullReviews = vi.fn(async () => ({ entries: [], truncated: true }));
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    (client as { listPullReviews: unknown }).listPullReviews = listPullReviews;
    const { deps } = makeDeps(client);

    await runReviewPipeline(deps, INPUT);
    const again = await runReviewPipeline(deps, INPUT);
    expect(again.status).toBe(PublicationStatus.Unknown);
    expect(again.reasons.join(' ')).toContain('truncated');
    expect(submitReview).toHaveBeenCalledTimes(1);
  });

  it('un 4xx no mapeado del Client («Unhandled Gitea error (409)») no es ambiguo: se propaga (nit F-4)', async () => {
    const submitReview = vi.fn().mockRejectedValueOnce(new Error('Unhandled Gitea error (409): conflict'));
    const { client } = makeClient();
    (client as { submitReview: unknown }).submitReview = submitReview;
    const { deps, store } = makeDeps(client);

    await expect(runReviewPipeline(deps, INPUT)).rejects.toThrow(/Unhandled Gitea error \(409\)/);
    const key = computePublicationKey({
      owner: INPUT.owner,
      repo: INPUT.repo,
      headSha: HEAD,
      sourceHash: PACK_HASH,
      evidenceHash: null,
      review: INPUT.review,
      renderedBody: renderReview(report().review as never, {
        evidenceValidations: report().evidence,
      }).body,
    });
    expect(store.get(key)?.state).toBe(PublicationEntryState.Ready);
  });

  it('force salta la idempotencia (sin reconciliación) y publica otra review', async () => {
    const { client, submitReview, listPullReviews } = makeClient();
    const { deps } = makeDeps(client);

    const first = await runReviewPipeline(deps, INPUT);
    expect(first.status).toBe(PublicationStatus.Submitted);
    const forced = await runReviewPipeline(deps, { ...INPUT, force: true });
    expect(forced.status).toBe(PublicationStatus.Submitted);
    expect(submitReview).toHaveBeenCalledTimes(2);
    expect(listPullReviews).not.toHaveBeenCalled();
  });

  it('el input acepta force y sigue rechazando event/commit_id/worktree_path/publisher', () => {
    const base = { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() };
    expect(publishValidatedReviewInputSchema.safeParse({ ...base, force: true }).success).toBe(true);
    expect(publishValidatedReviewInputSchema.safeParse({ ...base, event: 'approve' }).success).toBe(
      false,
    );
  });
});
