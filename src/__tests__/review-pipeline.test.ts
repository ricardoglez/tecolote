import { describe, expect, it, vi } from 'vitest';
import { ValidationError } from '../errors.js';
import { preparePublication } from '../review/publish.js';
import { renderReview } from '../review/render.js';
import { runReviewPipeline } from '../review/pipeline.js';
import { ReviewContext } from '../review/context.js';
import { createPublicationStore, createDurablePublicationStore } from '../review/publication-store.js';
import { defaultReviewCache } from '../review/cache.js';
import { publicationMarker } from '../review/publication-key.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishValidatedReviewInputSchema } from '../types/tools/publish-validated-review.types.js';
import { ReviewEvent, ReviewState, type SubmitReviewOptions } from '../types/client.types.js';
import {
  FindingCategory,
  FindingOrigin,
  PackVersion,
  PublicationEntryState,
  PublicationStatus,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type FindingV2,
  type ReviewPackV2,
  type ReviewPipelineDeps,
  type ValidationReport,
  type WorktreeContext,
} from '../types/review.types.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const BASE = '0'.repeat(40);

function pr(headSha: string, author = 'octo'): unknown {
  return {
    number: 7,
    user: { login: author },
    head: { sha: headSha, ref: 'feat' },
    base: { sha: BASE, ref: 'archivo-redactor' },
  };
}

function v2Finding(overrides: Partial<FindingV2> = {}): FindingV2 {
  return {
    id: 'B-1',
    severity: ReviewSeverity.Blocker,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Agent,
    path: 'src/a.ts',
    start_line: 10,
    summary: 'boom',
    evidence: [],
    ...overrides,
  };
}

function v1Review(): unknown {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: HEAD_A,
    pack_hash: 'p'.repeat(64),
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
  };
}

function v2Review(): unknown {
  return {
    schema_version: ReviewSchemaVersion.V2,
    head_sha: HEAD_A,
    source_hash: 's'.repeat(64),
    evidence_hash: 'e'.repeat(64),
    findings: [v2Finding()],
  };
}

function validReport(overrides: Partial<ValidationReport> = {}): ValidationReport {
  return {
    valid: true,
    errors: [],
    review: {
      schema_version: ReviewSchemaVersion.V1,
      head_sha: HEAD_A,
      pack_hash: 'p'.repeat(64),
      findings: [],
      verdict: { value: VerdictValue.ChangesRequired, event: VerdictEvent.RequestChanges, reasons: [] },
    },
    findings: [],
    evidence: [],
    downgrades: [],
    verdict: { value: VerdictValue.ChangesRequired, event: VerdictEvent.RequestChanges, reasons: [] },
    event: VerdictEvent.RequestChanges,
    ...overrides,
  };
}

function fakeClient(overrides: Partial<ReviewPipelineDeps['client']> = {}) {
  const submitReview = vi.fn(async (_options: SubmitReviewOptions) => ({
    id: 99,
    state: ReviewState.RequestChanges,
    html_url: 'http://gitea.example.com/pr/7#review-99',
  }));
  const client: ReviewPipelineDeps['client'] = {
    getPR: vi.fn(async () => pr(HEAD_A)),
    getCommitStatus: vi.fn(async () => ({ state: 'success', total_count: 0, statuses: [] })) as never,
    getAuthenticatedUser: vi.fn(async () => ({ login: 'tecolote-review' })),
    listPullReviews: vi.fn(async () => []),
    getBaseUrl: () => 'http://gitea.example.com',
    submitReview,
    ...overrides,
  };
  return { client, submitReview };
}

const fakeCtx: WorktreeContext = {
  path: '/nonexistent/worktree',
  baseSha: BASE,
  headSha: HEAD_A,
  mergeBase: 'm'.repeat(40),
  cleanup: async () => {},
};

function depsWith(
  overrides: Partial<ReviewPipelineDeps>,
): ReviewPipelineDeps {
  return {
    store: createPublicationStore(),
    ...overrides,
    withWorktree: async <T>(_options: unknown, fn: (ctx: WorktreeContext) => Promise<T>) =>
      fn(fakeCtx),
  } as ReviewPipelineDeps;
}

const v1Pack = { pack_hash: 'p'.repeat(64), changed_files: [], diagnostics: [] };
const v2Pack = {
  pack_version: PackVersion.V2,
  source_hash: 's'.repeat(64),
  evidence_hash: 'e'.repeat(64),
  changed_files: [],
  diagnostics: [],
} as unknown as ReviewPackV2;

describe('runReviewPipeline (F3 1.1)', () => {
  it('una review inválida no publica: error de validación y cero POST', async () => {
    const { client, submitReview } = fakeClient();
    const report = validReport({
      valid: false,
      errors: [{ field: 'findings[F-1].severity', message: 'bad severity' }],
      review: null,
      verdict: null,
      event: null,
    });
    const prepare = (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => report, render: renderReview });

    await expect(
      runReviewPipeline(
        depsWith({ client, buildPack: async () => v1Pack as never, prepare }),
        { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      ),
    ).rejects.toThrow(ValidationError);

    expect(submitReview).not.toHaveBeenCalled();
  });

  it('publica el evento de la gate con el publisher derivado del token', async () => {
    const { client, submitReview } = fakeClient();
    const prepareSpy = vi.fn(
      async (options: Parameters<typeof preparePublication>[0]) =>
        preparePublication(options, { validate: async () => validReport(), render: renderReview }),
    );

    const result = await runReviewPipeline(
      depsWith({ client, buildPack: async () => v1Pack as never, prepare: prepareSpy }),
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
    );

    expect(client.getAuthenticatedUser).toHaveBeenCalled();
    expect(prepareSpy.mock.calls[0][0].publisher).toBe('tecolote-review');
    expect(prepareSpy.mock.calls[0][0].author).toBe('octo');
    expect(submitReview).toHaveBeenCalledTimes(1);
    const submitted = submitReview.mock.calls[0][0];
    expect(submitted.event).toBe(ReviewEvent.RequestChanges);
    expect(submitted.commit_id).toBe(HEAD_A);
    expect(result.status).toBe(PublicationStatus.Submitted);
    expect(result.review_id).toBe(99);
    expect(result.event).toBe(VerdictEvent.RequestChanges);
  });

  it('sin getToken no lee process.env: el token del clon queda undefined y la base sale del port', async () => {
    const { client } = fakeClient();
    const captured: Array<Record<string, unknown>> = [];
    const prepare = (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => validReport(), render: renderReview });
    const previous = process.env.GITEA_TOKEN;
    process.env.GITEA_TOKEN = 'env-poison';
    try {
      await runReviewPipeline(
        {
          store: createPublicationStore(),
          client,
          buildPack: async () => v1Pack as never,
          prepare,
          withWorktree: async <T>(options: unknown, fn: (ctx: WorktreeContext) => Promise<T>) => {
            captured.push(options as Record<string, unknown>);
            return fn(fakeCtx);
          },
        } as ReviewPipelineDeps,
        { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      );
    } finally {
      if (previous === undefined) delete process.env.GITEA_TOKEN;
      else process.env.GITEA_TOKEN = previous;
    }
    expect(captured[0]).toMatchObject({
      token: undefined,
      source: 'http://gitea.example.com/octo/tecolote-sandbox.git',
    });
  });

  it('si el autor del PR es el usuario del token, el evento de la gate es comment (nunca approve)', async () => {
    const { client, submitReview } = fakeClient({
      getAuthenticatedUser: vi.fn(async () => ({ login: 'octo' })),
      getPR: vi.fn(async () => pr(HEAD_A, 'octo')),
    });
    const report = validReport({
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
      event: VerdictEvent.Comment,
    });

    await runReviewPipeline(
      depsWith({
        client,
        buildPack: async () => v1Pack as never,
        prepare: (options: Parameters<typeof preparePublication>[0]) =>
          preparePublication(options, { validate: async () => report, render: renderReview }),
      }),
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
    );

    const submitted = submitReview.mock.calls[0][0];
    expect(submitted.event).toBe(ReviewEvent.Comment);
    expect(submitted.event).not.toBe(ReviewEvent.Approve);
  });

  it('head movido entre validar y publicar ⇒ stale_head y cero POST', async () => {
    const getPR = vi
      .fn()
      .mockResolvedValueOnce(pr(HEAD_A))
      .mockResolvedValueOnce(pr(HEAD_B));
    const { client, submitReview } = fakeClient({ getPR });

    const result = await runReviewPipeline(
      depsWith({
        client,
        buildPack: async () => v1Pack as never,
        prepare: (options: Parameters<typeof preparePublication>[0]) =>
          preparePublication(options, { validate: async () => validReport(), render: renderReview }),
      }),
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
    );

    expect(result.status).toBe(PublicationStatus.StaleHead);
    expect(result.reasons.join(' ')).toContain(HEAD_A);
    expect(result.reasons.join(' ')).toContain(HEAD_B);
    expect(submitReview).not.toHaveBeenCalled();
  });

  it('Review v2: construye pack v2 y pasa el contexto v2 al publicador (sin expectedPackHash)', async () => {
    const { client } = fakeClient();
    const buildPack = vi.fn(async () => v2Pack);
    const prepareSpy = vi.fn(
      async (options: Parameters<typeof preparePublication>[0]) =>
        preparePublication(options, {
          validate: async () =>
            validReport({
              review: {
                schema_version: ReviewSchemaVersion.V2,
                head_sha: HEAD_A,
                source_hash: 's'.repeat(64),
                evidence_hash: 'e'.repeat(64),
                findings: [],
                verdict: {
                  value: VerdictValue.ChangesRequired,
                  event: VerdictEvent.RequestChanges,
                },
              } as never,
              findings: [],
            }),
          render: renderReview,
        }),
    );

    const result = await runReviewPipeline(
      depsWith({ client, buildPack: buildPack as never, prepare: prepareSpy }),
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v2Review() },
    );

    expect(buildPack).toHaveBeenCalledTimes(1);
    expect(buildPack.mock.calls[0][0]).toMatchObject({ packVersion: PackVersion.V2 });
    const options = prepareSpy.mock.calls[0][0];
    expect(options.v2).toEqual({
      mergeBase: fakeCtx.mergeBase,
      diagnostics: [],
      expectedSourceHash: 's'.repeat(64),
      expectedEvidenceHash: 'e'.repeat(64),
    });
    expect(options.changedFiles).toEqual([]);
    expect(options.expectedPackHash).toBeUndefined();
    expect(result.source_hash).toBe('s'.repeat(64));
    expect(result.evidence_hash).toBe('e'.repeat(64));
  });

  it('Review v1: construye pack v1 y publica con expectedPackHash', async () => {
    const { client } = fakeClient();
    const buildPack = vi.fn(async () => v1Pack as never);
    const prepareSpy = vi.fn(
      async (options: Parameters<typeof preparePublication>[0]) =>
        preparePublication(options, { validate: async () => validReport(), render: renderReview }),
    );

    await runReviewPipeline(
      depsWith({ client, buildPack, prepare: prepareSpy }),
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
    );

    expect(buildPack.mock.calls[0][0]).toMatchObject({ packVersion: PackVersion.V1 });
    const options = prepareSpy.mock.calls[0][0];
    expect(options.expectedPackHash).toBe('p'.repeat(64));
    expect(options.v2).toBeUndefined();
  });
});

describe('publish_validated_review input schema', () => {
  const base = { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() };

  it('acepta la entrada válida', () => {
    expect(publishValidatedReviewInputSchema.safeParse(base).success).toBe(true);
    expect(
      publishValidatedReviewInputSchema.safeParse({ ...base, run_checks: true })
        .success,
    ).toBe(true);
  });

  it.each(['event', 'commit_id', 'worktree_path', 'publisher'])(
    'rechaza el campo extra %s',
    (field) => {
      const parsed = publishValidatedReviewInputSchema.safeParse({ ...base, [field]: 'approve' });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(JSON.stringify(parsed.error.issues)).toContain(field);
      }
    },
  );
});

describe('runReviewPipeline: un clon por corrida con ReviewContext (F5 1.5, review 367 F-2)', () => {
  it('pack y validate comparten un solo clon y el ctx.path del lease', async () => {
    const { client, submitReview } = fakeClient();
    let clones = 0;
    const withWorktree = async <T>(_options: unknown, fn: (ctx: WorktreeContext) => Promise<T>): Promise<T> => {
      clones += 1;
      return fn(fakeCtx);
    };
    const context = new ReviewContext({ withWorktree });
    const headDirs: string[] = [];
    const buildPack = async (input: { headDir: string }) => {
      headDirs.push(input.headDir);
      return v1Pack as never;
    };
    const prepare = (options: Parameters<typeof preparePublication>[0]) => {
      headDirs.push(options.headDir);
      return preparePublication(options, { validate: async () => validReport(), render: renderReview });
    };

    const result = await runReviewPipeline(
      { store: createPublicationStore(), client, buildPack, prepare, reviewContext: context } as ReviewPipelineDeps,
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
    );

    expect(clones).toBe(1);
    expect(headDirs).toEqual([fakeCtx.path, fakeCtx.path]);
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(PublicationStatus.Submitted);
  });

  it('dos corridas concurrentes del mismo head comparten un clon', async () => {
    let clones = 0;
    const withWorktree = async <T>(_options: unknown, fn: (ctx: WorktreeContext) => Promise<T>): Promise<T> => {
      clones += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return fn(fakeCtx);
    };
    const context = new ReviewContext({ withWorktree });
    const prepare = (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => validReport(), render: renderReview });
    const run = () => {
      const { client } = fakeClient();
      return runReviewPipeline(
        {
          store: createPublicationStore(),
          client,
          buildPack: async () => v1Pack as never,
          prepare,
          reviewContext: context,
        } as ReviewPipelineDeps,
        { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      );
    };
    const [a, b] = await Promise.all([run(), run()]);
    expect(clones).toBe(1);
    expect(a.status).toBe(PublicationStatus.Submitted);
    expect(b.status).toBe(PublicationStatus.Submitted);
  });
});

describe('runReviewPipeline: tienda durable tras reinicio (F6 T6.1, D1/D2)', () => {
  function runWithStore(
    store: ReturnType<typeof createPublicationStore>,
    overrides: Partial<ReviewPipelineDeps['client']> = {},
  ) {
    const { client, submitReview } = fakeClient(overrides);
    const prepare = (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => validReport(), render: renderReview });
    return {
      submitReview,
      run: runReviewPipeline(
        depsWith({ client, store, buildPack: async () => v1Pack as never, prepare }),
        { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review: v1Review() },
      ),
    };
  }

  it('un submitted sobrevive al reinicio: already_published y cero POST', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-pipe-'));
    try {
      const filePath = join(dir, 'store.json');
      const first = await runWithStore(createDurablePublicationStore({ filePath })).run;
      expect(first.status).toBe(PublicationStatus.Submitted);
      expect(first.review_id).toBe(99);

      const afterRestart = runWithStore(createDurablePublicationStore({ filePath }));
      const second = await afterRestart.run;
      expect(second.status).toBe(PublicationStatus.AlreadyPublished);
      expect(second.review_id).toBe(99);
      expect(afterRestart.submitReview).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('crash entre begin y complete: el submitting se vuelve unknown y reconcilia por marcador (POST llegó ⇒ cero POST)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-pipe-'));
    try {
      // Clave real derivada por una corrida normal.
      const baseline = await runWithStore(createPublicationStore()).run;
      const key = baseline.idempotency_key as string;
      expect(key).toMatch(/^[0-9a-f]{64}$/);

      // Simula el proceso A: begin(key) persistido y muerte antes de complete.
      const filePath = join(dir, 'store.json');
      writeFileSync(filePath, JSON.stringify({ version: 1, entries: { [key]: { state: 'submitting' } } }));

      const store = createDurablePublicationStore({ filePath });
      expect(store.get(key)?.state).toBe(PublicationEntryState.Unknown);

      const marker = publicationMarker(key);
      const after = runWithStore(store, {
        listPullReviews: vi.fn(async () => ({
          truncated: false,
          entries: [{ id: 555, body: `review publicado\n\n${marker}\n`, state: 'REQUEST_CHANGES' }],
        })) as never,
      });
      const result = await after.run;

      expect(result.status).toBe(PublicationStatus.Submitted);
      expect(result.review_id).toBe(555);
      expect(after.submitReview).not.toHaveBeenCalled();
      // El estado reconciliado quedó persistido.
      const reloaded = createDurablePublicationStore({ filePath });
      expect(reloaded.get(key)).toMatchObject({ state: PublicationEntryState.Submitted, review_id: 555 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('crash entre begin y complete sin marcador en Gitea: ausencia confirmada ⇒ exactamente un POST', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-pipe-'));
    try {
      const baseline = await runWithStore(createPublicationStore()).run;
      const key = baseline.idempotency_key as string;
      const filePath = join(dir, 'store.json');
      writeFileSync(filePath, JSON.stringify({ version: 1, entries: { [key]: { state: 'submitting' } } }));

      const store = createDurablePublicationStore({ filePath });
      const after = runWithStore(store, {
        listPullReviews: vi.fn(async () => ({ truncated: false, entries: [] })) as never,
      });
      const result = await after.run;

      expect(result.status).toBe(PublicationStatus.Submitted);
      expect(result.review_id).toBe(99);
      expect(after.submitReview).toHaveBeenCalledTimes(1);
      const reloaded = createDurablePublicationStore({ filePath });
      expect(reloaded.get(key)).toMatchObject({ state: PublicationEntryState.Submitted, review_id: 99 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runReviewPipeline: caché por defecto compartida con get_cached_review (F6 T6.2, review 376 F-4)', () => {
  it('sin deps.cache escribe en defaultReviewCache, la misma que lee la tool', async () => {
    const { client } = fakeClient();
    const prepare = (options: Parameters<typeof preparePublication>[0]) =>
      preparePublication(options, { validate: async () => validReport(), render: renderReview });
    const review = {
      ...(v1Review() as Record<string, unknown>),
      prompt_hash: 'dedicated-prompt-hash'.padEnd(64, '0'),
      model: 'dedicated-model',
    };
    await runReviewPipeline(
      depsWith({ client, buildPack: async () => v1Pack as never, prepare }),
      { owner: 'octo', repo: 'tecolote-sandbox', number: 7, review },
    );
    const keys = defaultReviewCache.keysForHead?.({ owner: 'octo', repo: 'tecolote-sandbox', head_sha: HEAD_A }) ?? [];
    expect(keys.some((k) => k.prompt_hash === 'dedicated-prompt-hash'.padEnd(64, '0') && k.model_id === 'dedicated-model')).toBe(true);
  });
});
