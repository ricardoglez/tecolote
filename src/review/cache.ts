import {
  ReviewSchemaVersion,
  type ReviewCache,
  type ReviewCacheEntry,
  type ReviewCacheGetOptions,
  type ReviewCacheHeadSource,
  type ReviewCacheKey,
  type ReviewCacheLookup,
  type ReviewCacheSource,
} from '../types/review.types.js';

/** Clave del índice de fuente: los 4 campos de identidad de fuente. */
function sourceKey(source: ReviewCacheSource): string {
  return JSON.stringify([source.owner, source.repo, source.head_sha, source.source_hash]);
}

/** Clave del índice por head: owner/repo/head_sha. */
function headKey(source: ReviewCacheHeadSource): string {
  return JSON.stringify([source.owner, source.repo, source.head_sha]);
}

/** Reconstruye la clave de 6 campos a partir de la clave canónica del `Map` (store pre-poblado). */
function parseCacheKey(raw: string): ReviewCacheKey | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length === 6 &&
      parsed.every((part) => typeof part === 'string')
    ) {
      const [owner, repo, head_sha, source_hash, prompt_hash, model_id] = parsed as string[];
      return { owner, repo, head_sha, source_hash, prompt_hash, model_id };
    }
  } catch {
    // Clave ajena al formato canónico: se ignora para los índices.
  }
  return null;
}

/** Clave canónica: los 6 campos, en orden fijo, serializados como JSON. */
function cacheKey(key: ReviewCacheKey): string {
  return JSON.stringify([
    key.owner,
    key.repo,
    key.head_sha,
    key.source_hash,
    key.prompt_hash,
    key.model_id,
  ]);
}

/**
 * Factory del caché de reviews validados por evidencia. Sin clases: un `Map`
 * cerrado por el factory (puede inyectarse un store compartido/persistente para
 * sobrevivir corridas stdio). El mismo `(owner, repo, head_sha, source_hash,
 * prompt_hash, model_id)` devuelve la misma review validada y el Markdown
 * renderizado; cambiar cualquiera de los 6 campos es un miss. En v2
 * `source_hash` sustituye a `pack_hash` en la clave (D7): un cambio de
 * `evidence_hash` (CI) no invalida la entrada. El `schema_version` esperado se
 * pasa en `get` (default v1): una entrada de otra versión es miss con motivo
 * `schema_version_mismatch`. Este módulo no invoca ningún LLM: sólo guarda y
 * devuelve lo ya validado/renderizado.
 */
export function createReviewCache(
  store: Map<string, ReviewCacheEntry> = new Map(),
): ReviewCache {
  const bySource = new Map<string, ReviewCacheKey[]>();
  const byHead = new Map<string, ReviewCacheKey[]>();

  const index = (key: ReviewCacheKey): void => {
    const canonical = cacheKey(key);
    const srcId = sourceKey(key);
    const srcList = bySource.get(srcId) ?? [];
    if (!srcList.some((k) => cacheKey(k) === canonical)) {
      srcList.push({ ...key });
      bySource.set(srcId, srcList);
    }
    const head = headKey(key);
    const headList = byHead.get(head) ?? [];
    if (!headList.some((k) => cacheKey(k) === canonical)) {
      headList.push({ ...key });
      byHead.set(head, headList);
    }
  };

  // Un store inyectado puede venir pre-poblado (restaurado de disco o
  // compartido entre instancias): los índices se reconstruyen desde sus claves.
  for (const raw of store.keys()) {
    const key = parseCacheKey(raw);
    if (key !== null) {
      index(key);
    }
  }

  return {
    get(key: ReviewCacheKey, options: ReviewCacheGetOptions = {}): ReviewCacheLookup {
      const id = cacheKey(key);

      if (options.force) {
        return { hit: false, entry: null, reason: 'force' };
      }

      const entry = store.get(id);
      if (!entry) {
        return { hit: false, entry: null, reason: 'miss' };
      }

      const expected = options.schema_version ?? ReviewSchemaVersion.V1;
      if (entry.schema_version !== expected) {
        return { hit: false, entry: null, reason: 'schema_version_mismatch' };
      }

      return { hit: true, entry, reason: null };
    },

    set(key: ReviewCacheKey, entry: ReviewCacheEntry): void {
      store.set(cacheKey(key), entry);
      index(key);
    },

    clear(): void {
      store.clear();
      bySource.clear();
      byHead.clear();
    },

    keysForSource(source: ReviewCacheSource): ReviewCacheKey[] {
      const list = bySource.get(sourceKey(source));
      return list ? list.map((k) => ({ ...k })) : [];
    },

    keysForHead(source: ReviewCacheHeadSource): ReviewCacheKey[] {
      const list = byHead.get(headKey(source));
      return list ? list.map((k) => ({ ...k })) : [];
    },
  };
}

/**
 * Caché por defecto del proceso (F5/F6): la comparten el pipeline de publicación y
 * la tool read-only `get_cached_review`, para que un hit refleje lo que la corrida
 * de `publish_validated_review` validó en este proceso.
 */
export const defaultReviewCache: ReviewCache = createReviewCache();
