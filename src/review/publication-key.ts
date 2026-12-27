import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical.js';
import { GATE_VERSION } from './gate.js';

/**
 * Prefijo del marcador HTML que el publicador añade al final del body para
 * poder reconciliar contra Gitea: `<!-- tecolote-review:<key> -->`. El
 * renderer no lo conoce (v1 sigue byte-idéntico).
 */
export const REVIEW_MARKER_PREFIX = '<!-- tecolote-review:';
export const REVIEW_MARKER_SUFFIX = ' -->';

/** Marcador exacto de una clave de publicación. */
export function publicationMarker(key: string): string {
  return `${REVIEW_MARKER_PREFIX}${key}${REVIEW_MARKER_SUFFIX}`;
}

/** SHA-256 hex de una cadena UTF-8. */
function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Entradas de la clave de idempotencia (D4). */
export interface PublicationKeyInput {
  owner: string;
  repo: string;
  headSha: string;
  /** `pack_hash` en v1; `source_hash` en v2. */
  sourceHash: string;
  /** `evidence_hash` en v2; `null` en v1 (el pack v1 no separa evidencia). */
  evidenceHash: string | null;
  /** Review canónica recibida (se hashea su JSON canónico). */
  review: unknown;
  /** Body renderizado ANTES de añadir el marcador. */
  renderedBody: string;
}

/**
 * Clave de idempotencia de una publicación (D4): SHA-256 del JSON canónico de
 * `{v, owner, repo, head_sha, source_hash, evidence_hash, review_hash,
 * gate_version, render_hash}`. Misma clave ⇒ misma publicación.
 */
export function computePublicationKey(input: PublicationKeyInput): string {
  return sha256Hex(
    canonicalJson({
      v: 1,
      owner: input.owner,
      repo: input.repo,
      head_sha: input.headSha,
      source_hash: input.sourceHash,
      evidence_hash: input.evidenceHash,
      review_hash: sha256Hex(canonicalJson(input.review)),
      gate_version: GATE_VERSION,
      render_hash: sha256Hex(input.renderedBody),
    }),
  );
}

/** ¿El body lleva el marcador de esa clave? (reconciliación) */
export function hasPublicationMarker(body: string | null | undefined, key: string): boolean {
  return typeof body === 'string' && body.includes(publicationMarker(key));
}
