import { describe, expect, it, vi } from 'vitest';
import { preparePublication } from '../review/publish.js';
import { renderReview } from '../review/render.js';
import { runReviewPipeline } from '../review/pipeline.js';
import { createReviewCache } from '../review/cache.js';
import { createPublicationStore } from '../review/publication-store.js';
import { ReviewState, type SubmitReviewOptions } from '../types/client.types.js';
import {
  FindingCategory,
  FindingOrigin,
  PackVersion,
  PublicationStatus,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type EvidenceValidation,
  type FindingV2,
  type ReviewCacheEntry,
  type ReviewPackV2,
  type ValidationReport,
  type WorktreeContext,
} from '../types/review.types.js';

const HEAD = 'a'.repeat(40);
const BASE = '0'.repeat(40);
const PACK_HASH = 'p'.repeat(64);
const PROMPT_HASH = 'q'.repeat(64);
const MODEL_ID = 'deepseek-v4.1-flash';
const SOURCE_HASH = 's'.repeat(64);
const EVIDENCE_1 = 'e'.repeat(64);
const EVIDENCE_2 = 'f'.repeat(64);

const fakeCtx: WorktreeContext = {
  path: '/nonexistent/worktree',
  baseSha: BASE,
  headSha: HEAD,
  mergeBase: 'm'.repeat(40),
  cleanup: async () => {},
};

const healthyFields = {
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
};

const v1Pack = { pack_hash: PACK_HASH, changed_files: [], diagnostics: [], ...healthyFields };

function v1Review(withMeta = true): Record<string, unknown> {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: HEAD,
    pack_hash: PACK_HASH,
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    ...(withMeta ? { prompt_hash: PROMPT_HASH, model: MODEL_ID } : {}),
  };
}

function v2Review(evidenceHash: string): Record<string, unknown> {
  return {
    schema_version: ReviewSchemaVersion.V2,
    head_sha: HEAD,
    source_hash: SOURCE_HASH,
    evidence_hash: evidenceHash,
    findings: [],
    prompt_hash: PROMPT_HASH,
    model: MODEL_ID,
  };
}

function v1Report(): ValidationReport {
  const review = v1Review() as never;
  return {
    valid: true,
    errors: [],
    review,
    findings: [],
    evidence: [],
    downgrades: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    event: VerdictEvent.Comment,
  };
}

function v2Report(evidenceHash: string): ValidationReport {
  return {
    valid: true,
    errors: [],
    review: {
      schema_version: ReviewSchemaVersion.V2,
      head_sha: HEAD,
      source_hash: SOURCE_HASH,
      evidence_hash: evidenceHash,
      findings: [],
      prompt_hash: PROMPT_HASH,
      model: MODEL_ID,
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    } as never,
    findings: [],
    evidence: [],
    downgrades: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    event: VerdictEvent.Comment,
  };
}

function makeClient() {
  const submitReview = vi.fn(async (_options: SubmitReviewOptions) => ({
    id: 99,
    state: ReviewState.Comment,
    html_url: 'http://gitea.example.com/pr/7#review-99',
  }));
  const client = {
    getPR: vi.fn(async () => ({
      number: 7,
      user: { login: 'octo' },
      head: { sha: HEAD },
      base: { sha: BASE },
    })),
    getCommitStatus: vi.fn(async () => ({ state: 'success', total_count: 0, statuses: [] })),
    getAuthenticatedUser: vi.fn(async () => ({ login: 'tecolote-review' })),
    listPullReviews: vi.fn(async () => ({ entries: [], truncated: false })),
    getBaseUrl: () => 'http://gitea.example.com',
    submitReview,
  };
  return { client, submitReview };
}

describe('runReviewPipeline: caché de reviews validadas (F3 1.3, D7)', () => {
  it('v2: misma fuente con distinto evidence_hash es hit sin revalidar y reporta evidence_changed', async () => {
    const { client, submitReview } = makeClient();
    const cache = createReviewCache();
    const validateSpy = vi.fn(async () => v2Report(EVIDENCE_1));
    const buildPack = vi
      .fn()
      .mockResolvedValueOnce({
        pack_version: PackVersion.V2,
        source_hash: SOURCE_HASH,
        evidence_hash: EVIDENCE_1,
        changed_files: [],
        diagnostics: [],
        ...healthyFields,
      } as unknown as ReviewPackV2)
      .mockResolvedValueOnce({
        pack_version: PackVersion.V2,
        source_hash: SOURCE_HASH,
        evidence_hash: EVIDENCE_2,
        changed_files: [],
        diagnostics: [],
        ...healthyFields,
      } as unknown as ReviewPackV2);

    const deps = {
      client,
      cache,
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;

    const first = await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v2Review(EVIDENCE_1),
    });
    expect(first.status).toBe(PublicationStatus.Submitted);
    expect(validateSpy).toHaveBeenCalledTimes(1);
    expect(first.reasons).toEqual([]);

    const second = await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v2Review(EVIDENCE_2),
    });
    expect(second.status).toBe(PublicationStatus.Submitted);
    expect(validateSpy).toHaveBeenCalledTimes(1); // hit: sin revalidar evidencia
    expect(second.reasons).toContain('evidence_changed');
    expect(submitReview).toHaveBeenCalledTimes(2); // clave distinta (evidence_hash entra en la clave)
    expect(second.evidence_hash).toBe(EVIDENCE_2);
  });

  it('force: miss con reason force ⇒ revalida y no marca evidence_changed', async () => {
    const { client } = makeClient();
    const cache = createReviewCache();
    const validateSpy = vi.fn(async () => v1Report());
    const deps = {
      client,
      cache,
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack: async () => v1Pack as never,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;

    const input = {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v1Review(),
    };
    await runReviewPipeline(deps, input);
    expect(validateSpy).toHaveBeenCalledTimes(1);

    const forced = await runReviewPipeline(deps, { ...input, force: true });
    expect(forced.status).toBe(PublicationStatus.Submitted);
    expect(validateSpy).toHaveBeenCalledTimes(2); // force ignora la caché
    expect(forced.reasons).not.toContain('evidence_changed');
  });

  it('una entrada de otro schema_version en la clave es miss ⇒ valida normalmente', async () => {
    const { client } = makeClient();
    const cache = createReviewCache();
    const staleEntry: ReviewCacheEntry = {
      schema_version: ReviewSchemaVersion.V2,
      review: { schema_version: ReviewSchemaVersion.V2 } as never,
      rendered: { body: 'viejo', inline_comments: [] },
    };
    cache.set(
      {
        owner: 'octo',
        repo: 'tecolote-sandbox',
        head_sha: HEAD,
        source_hash: PACK_HASH,
        prompt_hash: PROMPT_HASH,
        model_id: MODEL_ID,
      },
      staleEntry,
    );
    const validateSpy = vi.fn(async () => v1Report());
    const deps = {
      client,
      cache,
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack: async () => v1Pack as never,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;

    const result = await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v1Review(),
    });
    expect(result.status).toBe(PublicationStatus.Submitted);
    expect(validateSpy).toHaveBeenCalledTimes(1); // miss ⇒ validate corre (no se usó la entrada v2)
  });

  it('sin prompt_hash/model en el Review no se consulta la caché (dos corridas validan dos veces)', async () => {
    const { client } = makeClient();
    const cache = createReviewCache();
    const validateSpy = vi.fn(async () => v1Report());
    const deps = {
      client,
      cache,
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack: async () => v1Pack as never,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;

    const input = {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v1Review(false),
    };
    await runReviewPipeline(deps, input);
    await runReviewPipeline(deps, input);
    expect(validateSpy).toHaveBeenCalledTimes(2);
  });

  it('v1: hit por pack_hash guarda la entrada con el schema_version v1', async () => {
    const { client } = makeClient();
    const cache = createReviewCache();
    const validateSpy = vi.fn(async () => v1Report());
    const deps = {
      client,
      cache,
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack: async () => v1Pack as never,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;

    await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v1Review(),
    });
    expect(validateSpy).toHaveBeenCalledTimes(1);

    await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v1Review(),
    });
    expect(validateSpy).toHaveBeenCalledTimes(1); // hit por pack_hash
  });
});


describe('runReviewPipeline: hit de caché conserva evidencia y degradaciones (review 317)', () => {
  const oldFinding: FindingV2 = {
    id: 'B-1',
    severity: ReviewSeverity.Blocker,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Agent,
    path: 'src/a.ts',
    start_line: 5,
    summary: 'old side',
    evidence: [
      {
        path: 'src/a.ts',
        line: 5,
        quote: 'viejo',
        content_sha256: 'c'.repeat(64),
        side: 'old',
      },
    ],
  };
  const oldValidation: EvidenceValidation = {
    finding_id: 'B-1',
    index: 0,
    path: 'src/a.ts',
    line: 5,
    valid: true,
    reason: null,
  };
  const changedFiles = [
    {
      path: 'src/a.ts',
      status: 'modified',
      additions: 3,
      deletions: 1,
      language: 'ts',
      binary: false,
      hunks: [],
      changed_line_ranges: { new: [{ start: 10, end: 12 }], old: [{ start: 5, end: 5 }] },
      head_content_sha256: 'h'.repeat(64),
      merge_base_content_sha256: 'b'.repeat(64),
    },
  ];
  const v2Pack = {
    pack_version: PackVersion.V2,
    source_hash: SOURCE_HASH,
    evidence_hash: EVIDENCE_1,
    changed_files: changedFiles,
    diagnostics: [],
    ...healthyFields,
  } as unknown as ReviewPackV2;

  function makeDeps(client: unknown, validateSpy: ReturnType<typeof vi.fn>) {
    return {
      client,
      cache: createReviewCache(),
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack: async () => v2Pack,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;
  }

  it('hit con finding old-side: el inline se ancla por old_line (no cae a new ni se descarta)', async () => {
    const submitReview = vi.fn(async (_options: SubmitReviewOptions) => ({
      id: 99,
      state: ReviewState.RequestChanges,
      html_url: 'u',
    }));
    const client = {
      getPR: vi.fn(async () => ({
        number: 7,
        user: { login: 'octo' },
        head: { sha: HEAD },
        base: { sha: BASE },
      })),
      getCommitStatus: vi.fn(async () => ({ state: 'success', total_count: 0, statuses: [] })),
      getAuthenticatedUser: vi.fn(async () => ({ login: 'tecolote-review' })),
      listPullReviews: vi.fn(async () => ({ entries: [], truncated: false })),
      getBaseUrl: () => 'http://gitea.example.com',
      submitReview,
    };
    const downgrades = [
      {
        finding_id: 'B-1',
        from: ReviewSeverity.Blocker,
        to: ReviewSeverity.Important,
        reason: 'evidencia sin verificar',
      },
    ];
    const validateSpy = vi.fn(async () => ({
      valid: true,
      errors: [],
      review: {
        schema_version: ReviewSchemaVersion.V2,
        head_sha: HEAD,
        source_hash: SOURCE_HASH,
        evidence_hash: EVIDENCE_1,
        findings: [oldFinding],
        prompt_hash: PROMPT_HASH,
        model: MODEL_ID,
        verdict: { value: VerdictValue.ChangesRequired, event: VerdictEvent.RequestChanges, reasons: [] },
      },
      findings: [oldFinding],
      evidence: [oldValidation],
      downgrades,
      verdict: { value: VerdictValue.ChangesRequired, event: VerdictEvent.RequestChanges, reasons: [] },
      event: VerdictEvent.RequestChanges,
    }));

    const deps = makeDeps(client, validateSpy);
    const secondPack = {
      ...v2Pack,
      evidence_hash: EVIDENCE_2,
    } as unknown as ReviewPackV2;
    (deps as { buildPack: ReturnType<typeof vi.fn> }).buildPack = vi
      .fn()
      .mockResolvedValueOnce(v2Pack)
      .mockResolvedValue(secondPack);
    const first = await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v2Review(EVIDENCE_1),
    });
    expect(first.status).toBe(PublicationStatus.Submitted);

    // Segunda corrida: cache hit (sin validate; evidence_hash distinto ⇒
    // clave de publicación nueva ⇒ POST). El inline old-side debe anclarse
    // igual por old_line gracias a las validaciones de evidencia cacheadas.
    const second = await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v2Review(EVIDENCE_2),
    });
    expect(second.status).toBe(PublicationStatus.Submitted);

    const posted = submitReview.mock.calls[1][0] as {
      comments: Array<{ path: string; old_line?: number; line?: number }>;
    };
    expect(posted.comments).toHaveLength(1);
    expect(posted.comments[0].old_line).toBe(5);
    expect(posted.comments[0].line).toBeUndefined();
    // Los downgrades cacheados se devuelven en el hit.
    expect(second.validation?.downgrades).toEqual(downgrades);
    expect(first.validation?.downgrades).toEqual(downgrades);
  });
});

describe('runReviewPipeline: la caché no exime de la salud del pack actual (F4 1.2, D4b)', () => {
  it('v2: hit con ci.failure sin acknowledged ⇒ descarta el hit y falla con health_unacknowledged:ci.failure sin POST', async () => {
    const { client, submitReview } = makeClient();
    const cache = createReviewCache();
    const validateSpy = vi
      .fn()
      .mockResolvedValueOnce(v2Report(EVIDENCE_1))
      .mockResolvedValue({
        valid: false,
        errors: [
          {
            field: 'health.ci.failure',
            message:
              'health_unacknowledged:ci.failure: pack health requires a blocker or important finding with origin ci',
          },
        ],
        review: null,
        findings: [],
        evidence: [],
        downgrades: [],
        verdict: null,
        event: null,
      } as ValidationReport);
    const failingPack = {
      pack_version: PackVersion.V2,
      source_hash: SOURCE_HASH,
      evidence_hash: EVIDENCE_2,
      changed_files: [],
      diagnostics: [],
      ...healthyFields,
      ci: { state: 'failure', total_count: 1, statuses: [] },
    } as unknown as ReviewPackV2;
    const buildPack = vi
      .fn()
      .mockResolvedValueOnce({
        pack_version: PackVersion.V2,
        source_hash: SOURCE_HASH,
        evidence_hash: EVIDENCE_1,
        changed_files: [],
        diagnostics: [],
        ...healthyFields,
      } as unknown as ReviewPackV2)
      .mockResolvedValueOnce(failingPack);
    const deps = {
      client,
      cache,
      store: createPublicationStore(),
      withWorktree: async (
        _options: unknown,
        fn: (ctx: WorktreeContext) => Promise<unknown>,
      ) => fn(fakeCtx),
      buildPack,
      prepare: (options: Parameters<typeof preparePublication>[0], d?: { validate?: never }) =>
        preparePublication(options, {
          validate: (d?.validate ?? validateSpy) as never,
          render: renderReview,
        }),
    } as never;

    const first = await runReviewPipeline(deps, {
      owner: 'octo',
      repo: 'tecolote-sandbox',
      number: 7,
      review: v2Review(EVIDENCE_1),
    });
    expect(first.status).toBe(PublicationStatus.Submitted);
    expect(validateSpy).toHaveBeenCalledTimes(1);
    expect(submitReview).toHaveBeenCalledTimes(1);

    await expect(
      runReviewPipeline(deps, {
        owner: 'octo',
        repo: 'tecolote-sandbox',
        number: 7,
        review: v2Review(EVIDENCE_2),
      }),
    ).rejects.toThrow(/health_unacknowledged:ci\.failure/);

    // El hit se descartó: se volvió a validar y NO hubo segundo POST.
    expect(validateSpy).toHaveBeenCalledTimes(2);
    expect(submitReview).toHaveBeenCalledTimes(1);
  });
});
