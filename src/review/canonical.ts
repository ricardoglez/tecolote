import { createHash } from 'node:crypto';

/**
 * Serialización canónica de un ReviewPack (o fragmento): claves ordenadas
 * recursivamente, sin metadata volátil. Usada para calcular `pack_hash` de
 * forma reproducible entre corridas y entre directorios temporales distintos.
 */

/** Ordena recursivamente las claves de objetos (los arrays conservan su orden). */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortDeep);
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortDeep(source[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Serializa `value` como JSON canónico: claves de objeto ordenadas
 * recursivamente (orden de código UTF-16, determinista y sin locale).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

/** SHA-256 hex (64 caracteres) del JSON canónico de `payload`. */
export function computePackHash(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}
