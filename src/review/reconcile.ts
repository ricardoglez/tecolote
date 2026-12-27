import type { PullReviewScan } from '../types/client.types.js';
import { hasPublicationMarker } from './publication-key.js';
import type { ReconcileOutcome } from '../types/review.types.js';

/**
 * Reconciliación de una publicación `unknown` (D5): lee los reviews del PR y
 * busca el marcador de la clave en sus bodies. No hace POST ni decide el
 * reintento — eso es del pipeline. Cualquier fallo de lectura se reporta como
 * `error` (el estado debe quedarse en `unknown`, cero POST); una lectura
 * truncada en el tope de páginas tampoco confirma ausencia ⇒ `error`.
 */
export async function reconcilePublication(
  listReviews: () => Promise<PullReviewScan>,
  key: string,
): Promise<ReconcileOutcome> {
  let scan: PullReviewScan;
  try {
    scan = await listReviews();
  } catch (error) {
    return {
      status: 'error',
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  const match = scan.entries.find((review) => hasPublicationMarker(review.body, key));
  if (!match) {
    if (scan.truncated) {
      return {
        status: 'error',
        reason: 'reconciliation scan truncated at the page cap; cannot confirm the marker is absent',
      };
    }
    return { status: 'absent' };
  }

  return {
    status: 'found',
    review_id: match.id,
    ...(match.state !== undefined ? { state: match.state } : {}),
  };
}
