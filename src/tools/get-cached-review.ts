import { defaultReviewCache } from '../review/cache.js';
import { extractPrSummary } from '../review/pack.js';
import {
  ReviewSchemaVersion,
  type ReviewCacheEntry,
  type ReviewCacheLookup,
  type ReviewPackClient,
} from '../types/review.types.js';
import type {
  GetCachedReviewArgs,
  GetCachedReviewOptions,
  GetCachedReviewResult,
} from '../types/tools/get-cached-review.types.js';
import { asToolError, ok } from './tool-error.js';

function miss(reason: string): GetCachedReviewResult {
  return ok(JSON.stringify({ status: 'miss', reason }));
}

/**
 * Consulta read-only de la caché de reviews validadas del proceso (F6 T6.2).
 *
 * Resuelve el head actual del PR con un solo `getPR` (barato) y busca la
 * entrada en la caché por `(owner, repo, head_sha)` usando el índice
 * `keysForHead`; **no** reconstruye el pack de validación (review 376 F-1).
 * `prompt_hash` y `model_id` son filtros opcionales: si el caller manda uno o
 * ambos, sólo se consideran claves que coincidan (nunca se ignora un filtro);
 * si no manda ninguno, se toma la última clave validada de ese head.
 * Un hit devuelve `{status: "hit", schema_version, review, rendered, evidence,
 * downgrades[, evidence_hash]}`; un miss es un resultado normal
 * `{status: "miss", reason}` (`miss`, `force`, `schema_version_mismatch`).
 * No publica, no comenta, no llama a un LLM ni muta la caché. Si la lectura
 * del PR falla, el error tipado se devuelve como error de tool (nunca un miss).
 */
export async function getCachedReview(
  client: ReviewPackClient,
  args: GetCachedReviewArgs,
  options: GetCachedReviewOptions = {},
): Promise<GetCachedReviewResult> {
  const { owner, repo, number, schema_version, prompt_hash, model_id, force } = args;
  const cache = options.cache ?? defaultReviewCache;

  try {
    if (force === true) {
      return miss('force');
    }
    const schemaVersion = schema_version ?? ReviewSchemaVersion.V1;
    const { headSha } = extractPrSummary(await client.getPR(owner, repo, number));

    const keys = cache
      .keysForHead({ owner, repo, head_sha: headSha })
      .filter(
      (key) =>
        (prompt_hash === undefined || key.prompt_hash === prompt_hash) &&
        (model_id === undefined || key.model_id === model_id),
    );

    let lookup: ReviewCacheLookup = { hit: false, entry: null, reason: 'miss' };
    for (const key of keys.slice().reverse()) {
      const candidate = cache.get(key, { schema_version: schemaVersion });
      if (candidate.hit) {
        lookup = candidate;
        break;
      }
      if (candidate.reason === 'schema_version_mismatch') {
        lookup = candidate;
      }
    }

    if (!lookup.hit || lookup.entry === null) {
      return miss(lookup.reason ?? 'miss');
    }

    const entry: ReviewCacheEntry = lookup.entry;
    return ok(
      JSON.stringify({
        status: 'hit',
        schema_version: entry.schema_version,
        review: entry.review,
        rendered: entry.rendered,
        evidence: entry.evidence ?? [],
        downgrades: entry.downgrades ?? [],
        ...(entry.evidence_hash !== undefined ? { evidence_hash: entry.evidence_hash } : {}),
      }),
    );
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${number} not found in ${owner}/${repo}.`,
    }) as GetCachedReviewResult;
  }
}
