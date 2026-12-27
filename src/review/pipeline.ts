import { ServerError, TimeoutError, TypedError, ValidationError } from '../errors.js';
import { defaultReviewCache } from './cache.js';
import { computeVerdict } from './gate.js';
import { computePackHealth, healthAcknowledgmentErrors } from './pack-health.js';
import { snapshotCi } from './ci.js';
import {
  buildRepoSource,
  buildReviewPackFromWorktree,
  extractPrSummary,
} from './pack.js';
import { preparePublication, submitPreparedReview } from './publish.js';
import {
  computePublicationKey,
  publicationMarker,
  REVIEW_MARKER_PREFIX,
} from './publication-key.js';
import { createPublicationStore } from './publication-store.js';
import { reconcilePublication } from './reconcile.js';
import { formatValidationErrors } from './validation-errors.js';
import { defaultReviewContext, ReviewContext, withReviewLease } from './context.js';
import { isV2ReviewInput } from './validate.js';
import {
  PackVersion,
  PublicationEntryState,
  PublicationStatus,
  ReviewSchemaVersion,
  type PublicationEntry,
  type PublicationResult,
  type PublicationStore,
  type ReviewCacheEntry,
  type ReviewPack,
  type ReviewPackV2,
  type ReviewPipelineDeps,
  type ReviewPipelineInput,
  type ValidationReport,
} from '../types/review.types.js';

/** Tienda por defecto del proceso (F6 la hará durable). */
const defaultStore = createPublicationStore();
/** Caché por defecto del proceso (compartida con `get_cached_review`). */
const defaultCache = defaultReviewCache;

/** Login del autor del PR (o `unknown` si el payload no lo trae). */
function extractAuthor(pr: unknown): string {
  const login = (pr as { user?: { login?: unknown } | null })?.user?.login;
  return typeof login === 'string' && login.length > 0 ? login : 'unknown';
}

/** Ruta del head en el worktree aislado, el merge-base y los shas del PR. */
async function recogerShas(
  deps: ReviewPipelineDeps,
  input: ReviewPipelineInput,
): Promise<{ headSha: string; baseSha: string; author: string }> {
  const pr = await deps.client.getPR(input.owner, input.repo, input.number);
  const summary = extractPrSummary(pr);
  return { headSha: summary.headSha, baseSha: summary.baseSha, author: extractAuthor(pr) };
}

/**
 * ¿El fallo del POST es ambiguo (pudo haberse creado la review)? 5xx, timeout
 * o error de red/desconocido ⇒ sí. Un 4xx tipado ⇒ no (la review no existe).
 */
function isAmbiguousPostFailure(error: unknown): boolean {
  if (error instanceof ServerError || error instanceof TimeoutError) {
    return true;
  }
  if (error instanceof TypedError) {
    return false;
  }
  // `Client.throwFor` deja los 4xx no mapeados como Error genérico
  // «Unhandled Gitea error (4xx)»: es una respuesta determinista, no ambigua.
  if (error instanceof Error && /Unhandled Gitea error \(4\d\d\)/.test(error.message)) {
    return false;
  }
  return true;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Pipeline de publicación validada (change `expose-validated-publication`):
 * construye el pack del head en la versión del Review (`v1` con `pack_hash`,
 * `v2` con `source_hash`/`evidence_hash` y contexto v2), valida con esa
 * identidad, prepara el render, y publica **con idempotencia por clave** (D4):
 * el body lleva el marcador `<!-- tecolote-review:<key> -->` añadido por el
 * publicador; la tienda (D5) evita publicar dos veces la misma clave, y un
 * POST ambiguo (5xx/timeout) deja el estado en `unknown` sin retry — la
 * siguiente llamada reconcilia contra `GET /pulls/{n}/reviews`. `force` salta
 * la tienda y la reconciliación. El `publisher` es el login del token
 * (`GET /user`), nunca un campo de entrada. Si el head se movió antes de
 * publicar, devuelve `stale_head` sin POST.
 */
export async function runReviewPipeline(
  deps: ReviewPipelineDeps,
  input: ReviewPipelineInput,
): Promise<PublicationResult> {
  const { client } = deps;
  const { owner, repo, number, review } = input;
  const reviewContext =
    deps.reviewContext ??
    (deps.withWorktree ? new ReviewContext({ withWorktree: deps.withWorktree }) : defaultReviewContext);
  const buildPack = deps.buildPack ?? buildReviewPackFromWorktree;
  const prepare = deps.prepare ?? preparePublication;
  const store: PublicationStore = deps.store ?? defaultStore;
  const cache = deps.cache ?? defaultCache;
  const getToken = deps.getToken ?? (() => undefined);

  const { headSha, baseSha, author } = await recogerShas(deps, input);
  const { login: publisher } = await client.getAuthenticatedUser();
  const ci = await snapshotCi(client, owner, repo, headSha);
  const baseUrl =
    typeof client.getBaseUrl === 'function'
      ? client.getBaseUrl()
      : (deps.baseUrl ?? '');
  if (baseUrl.trim() === '') {
    throw new ValidationError(
      'baseUrl: the review port does not expose getBaseUrl() and no baseUrl was injected',
    );
  }
  const source = buildRepoSource(baseUrl, owner, repo);
  const v2 = isV2ReviewInput(review);

  return withReviewLease(
    reviewContext,
    {
      owner,
      repo,
      headSha,
      worktree: { source, baseSha, headSha, token: getToken(), prNumber: number },
    },
    async (ctx) => {
      const common = {
        headDir: ctx.path,
        mergeBase: ctx.mergeBase,
        source,
        repo: `${owner}/${repo}`,
        prNumber: number,
        baseSha,
        headSha,
        ci,
        token: getToken(),
        runChecks: input.runChecks ?? false,
        env: deps.env,
      };
      const pack = v2
        ? await buildPack({ ...common, packVersion: PackVersion.V2 })
        : await buildPack({ ...common, packVersion: PackVersion.V1 });

      // Re-check del head justo antes de publicar: si se movió, cero POST.
      const latest = extractPrSummary(await client.getPR(owner, repo, number));
      if (latest.headSha !== headSha) {
        return {
          status: PublicationStatus.StaleHead,
          reasons: [`head moved from ${headSha} to ${latest.headSha}`],
          ...(v2
            ? {
                source_hash: (pack as ReviewPackV2).source_hash,
                evidence_hash: (pack as ReviewPackV2).evidence_hash,
              }
            : {}),
        };
      }

      const sourceHash = v2
        ? (pack as ReviewPackV2).source_hash
        : (pack as ReviewPack).pack_hash;
      const evidenceHash = v2 ? (pack as ReviewPackV2).evidence_hash : null;
      const schemaVersion = v2 ? ReviewSchemaVersion.V2 : ReviewSchemaVersion.V1;

      const prepareOptions = {
        owner,
        repo,
        number,
        review,
        headDir: ctx.path,
        author,
        publisher,
        expectedHeadSha: headSha,
        pack,
        ...(v2
          ? {
              v2: {
                mergeBase: ctx.mergeBase,
                diagnostics: (pack as ReviewPackV2).diagnostics,
                expectedSourceHash: sourceHash,
                expectedEvidenceHash: evidenceHash as string,
              },
              changedFiles: (pack as ReviewPackV2).changed_files,
            }
          : { expectedPackHash: sourceHash }),
        ...(deps.sealBaseUrl !== undefined ? { sealBaseUrl: deps.sealBaseUrl } : {}),
      };

      // Caché de reviews validadas (D7): clave por identidad de FUENTE
      // (`source_hash` en v2; `pack_hash` en v1) + prompt_hash + model_id. Sólo
      // se consulta si el Review trae prompt_hash y model. Un hit reutiliza la
      // review validada sin revalidar evidencia ni llamar al LLM, y se
      // re-renderiza con el contexto actual del pack; un cambio de CI
      // (`evidence_hash`) se reporta como `evidence_changed` en `reasons`.
      const promptHash = (review as { prompt_hash?: unknown }).prompt_hash;
      const modelId = (review as { model?: unknown }).model;
      const cacheKey =
        typeof promptHash === 'string' &&
        promptHash.length > 0 &&
        typeof modelId === 'string' &&
        modelId.length > 0
          ? {
              owner,
              repo,
              head_sha: headSha,
              source_hash: sourceHash,
              prompt_hash: promptHash,
              model_id: modelId,
            }
          : null;
      const lookup =
        cacheKey === null
          ? null
          : cache.get(cacheKey, { force: input.force ?? false, schema_version: schemaVersion });
      const hit: ReviewCacheEntry | null = lookup?.hit ? lookup.entry : null;
      // Un hit no exime de la salud del pack actual (D4b): la review cacheada
      // debe reconocer los hechos `attention|blocking` del pack de hoy. Si no,
      // el hit se descarta y la review sigue el camino normal de validación.
      const currentHealth = hit === null ? null : computePackHealth(pack);
      const healthErrors =
        hit !== null && currentHealth !== null
          ? healthAcknowledgmentErrors(currentHealth, hit.review.findings, pack.policy.rules)
          : [];
      const cached: ReviewCacheEntry | null = hit !== null && healthErrors.length === 0 ? hit : null;

      let validation: ValidationReport;
      let prepared: Awaited<ReturnType<typeof prepare>>['prepared'];
      const reasons: string[] = [];
      if (healthErrors.length > 0) {
        reasons.push('health_unacknowledged');
      }

      if (cached !== null) {
        // Hit: gate recomputada con el actor actual (author/publisher pueden
        // cambiar entre la validación cacheada y esta publicación); sin
        // evidencia revalidada.
        const verdict = computeVerdict(cached.review.findings, author, publisher);
        const cachedReview = { ...cached.review, verdict };
        const report: ValidationReport = {
          valid: true,
          errors: [],
          review: cachedReview,
          findings: cachedReview.findings,
          // El hit no revalida evidencia: se reusan las validaciones cacheadas
          // (el renderer las necesita para decidir el lado del inline v2) y las
          // degradaciones que ya traía la review validada.
          evidence: cached.evidence ?? [],
          downgrades: cached.downgrades ?? [],
          verdict,
          event: verdict.event,
        };
        const result = await prepare(prepareOptions, { validate: async () => report });
        validation = result.validation;
        prepared = result.prepared;
        if (v2 && (cached.evidence_hash ?? null) !== evidenceHash) {
          reasons.push('evidence_changed');
        }
      } else {
        const result = await prepare(prepareOptions);
        validation = result.validation;
        prepared = result.prepared;
        if (prepared && cacheKey !== null && validation.review) {
          // Se guarda la review VALIDADA y el render; en v2 también el
          // evidence_hash para poder reportar el desvío en hits futuros.
          cache.set(cacheKey, {
            schema_version: schemaVersion,
            review: validation.review,
            rendered: prepared.rendered,
            evidence: validation.evidence,
            downgrades: validation.downgrades,
            ...(v2 ? { evidence_hash: evidenceHash } : {}),
          } as ReviewCacheEntry);
        }
      }

      if (!prepared) {
        throw new ValidationError(formatValidationErrors(validation.errors));
      }

      const key = computePublicationKey({
        owner,
        repo,
        headSha,
        sourceHash,
        evidenceHash,
        review,
        renderedBody: prepared.rendered.body,
      });
      const body = `${prepared.rendered.body}\n\n${publicationMarker(key)}\n`;
      const meta: Pick<
        PublicationResult,
        'event' | 'verdict' | 'idempotency_key' | 'source_hash' | 'evidence_hash'
      > = {
        event: prepared.event,
        ...(validation.verdict !== null ? { verdict: validation.verdict.value } : {}),
        idempotency_key: key,
        source_hash: sourceHash,
        ...(evidenceHash !== null ? { evidence_hash: evidenceHash } : {}),
      };

      const entry: PublicationEntry | undefined = input.force ? undefined : store.get(key);
      if (entry?.state === PublicationEntryState.Submitted && entry.review_id !== undefined) {
        return {
          ...meta,
          status: PublicationStatus.AlreadyPublished,
          review_id: entry.review_id,
          ...(entry.gitea_state !== undefined ? { state: entry.gitea_state } : {}),
          reasons: [...reasons],
          validation,
        };
      }

      if (entry?.state === PublicationEntryState.Submitting) {
        // POST en vuelo en este mismo proceso: no se reconcilia ni se
        // re-publica (evita el segundo POST de la carrera intra-proceso).
        return {
          status: PublicationStatus.Unknown,
          idempotency_key: key,
          source_hash: sourceHash,
          reasons: ['publication already in flight in this process'],
        };
      }

      if (entry?.state === PublicationEntryState.Unknown) {
        const reconciled = await reconcilePublication(
          () => client.listPullReviews(owner, repo, number),
          key,
        );
        if (reconciled.status === 'found') {
          store.complete(key, {
            review_id: reconciled.review_id,
            ...(reconciled.state !== undefined ? { state: reconciled.state } : {}),
          });
          return {
            ...meta,
            status: PublicationStatus.Submitted,
            review_id: reconciled.review_id,
            ...(reconciled.state !== undefined ? { state: reconciled.state } : {}),
            reasons: [`reconciled: ${REVIEW_MARKER_PREFIX}${key} found in review body`, ...reasons],
            validation,
          };
        }
        if (reconciled.status === 'error') {
          store.markUnknown(key, reconciled.reason);
          return {
            status: PublicationStatus.Unknown,
            idempotency_key: key,
            source_hash: sourceHash,
            reasons: [`reconciliation read failed: ${reconciled.reason}`],
          };
        }
        // Ausencia confirmada: la clave vuelve a ready y se reintenta una vez.
        store.markReady(key);
      }

      store.begin(key);
      let submitted;
      try {
        submitted = await submitPreparedReview(
          client,
          { owner, repo, number },
          prepared,
          body,
        );
      } catch (error) {
        if (isAmbiguousPostFailure(error)) {
          // D5: estado unknown con el motivo; nunca retry automático.
          store.markUnknown(key, describe(error));
          return {
            status: PublicationStatus.Unknown,
            idempotency_key: key,
            source_hash: sourceHash,
            reasons: [`POST failed ambiguously: ${describe(error)}`],
          };
        }
        store.markReady(key);
        throw error;
      }

      store.complete(key, {
        review_id: submitted.id,
        ...(submitted.state !== undefined ? { state: submitted.state } : {}),
      });
      return {
        ...meta,
        status: PublicationStatus.Submitted,
        review_id: submitted.id,
        state: submitted.state,
        reasons: [...reasons],
        validation,
      };
    },
  );
}
