import { TypedError } from '../errors.js';
import type { CombinedStatusResponse, CommitStatusResponse } from '../types/client.types.js';
import { CiState, type CiStatusEntry, type ReviewCi } from '../types/review.types.js';

/**
 * Normaliza el `state` de Gitea (`success`, `pending`, `failure`, `error`) a
 * `CiState`. Un estado desconocido se trata como `error` (conservador: nunca
 * se presenta como éxito algo que no se puede interpretar).
 */
function normalizeCiState(raw: string | undefined): CiState {
  switch (raw) {
    case 'success':
      return CiState.Success;
    case 'pending':
      return CiState.Pending;
    case 'failure':
      return CiState.Failure;
    case 'error':
      return CiState.Error;
    default:
      return CiState.Error;
  }
}

/** Convierte una entrada cruda de status en strings seguras. */
function normalizeStatus(status: CommitStatusResponse): CiStatusEntry {
  return {
    context: String(status.context ?? ''),
    status: String(status.status ?? ''),
    description: String(status.description ?? ''),
    target_url: String(status.target_url ?? ''),
  };
}

/**
 * Construye el snapshot de CI del head a partir de la respuesta combinada de
 * Gitea. Es una función pura: nunca lanza y normaliza los quirks conocidos
 * (`statuses: null` / `total_count: 0` ⇒ `no_checks`, nunca `success`).
 */
export function buildCiSnapshot(
  response: CombinedStatusResponse | null | undefined,
): ReviewCi {
  if (response == null) {
    return { state: CiState.NoChecks, total_count: 0, statuses: [] };
  }

  const totalCount =
    typeof response.total_count === 'number' && Number.isFinite(response.total_count)
      ? response.total_count
      : 0;
  const statuses = response.statuses;

  // Quirk Gitea 28.4: statuses: null significa "sin checks", y total_count: 0
  // tampoco debe leerse como "verde".
  if (statuses == null || totalCount === 0) {
    return { state: CiState.NoChecks, total_count: 0, statuses: [] };
  }

  return {
    state: normalizeCiState(response.state),
    total_count: totalCount,
    statuses: statuses.map(normalizeStatus),
  };
}

/** Describe un error de CI con status/código/mensaje legible, sin tumbar el pack. */
function describeCiError(error: unknown): string {
  if (error instanceof TypedError) {
    return `status ${error.statusCode} (${error.kind}): ${error.toMessage()}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Snapshot de CI para el caso en que la API de commit status falló: `state`
 * `unavailable` con el detalle del error HTTP/desconocido. El pack sigue vivo.
 */
export function ciUnavailable(error: unknown): ReviewCi {
  return {
    state: CiState.Unavailable,
    total_count: 0,
    statuses: [],
    error: describeCiError(error),
  };
}

/** Cliente mínimo para leer el estado de CI de un commit. */
export interface CommitStatusReader {
  getCommitStatus(owner: string, repo: string, ref: string): Promise<CombinedStatusResponse>;
}

/**
 * Snapshot de CI del head tolerante a fallos: si la API de commit status falla,
 * devuelve `unavailable` con el motivo (el pack sigue vivo). Único helper para
 * la tool de validación y el pipeline de publicación.
 */
export async function snapshotCi(
  client: CommitStatusReader,
  owner: string,
  repo: string,
  headSha: string,
): Promise<ReviewCi> {
  try {
    return buildCiSnapshot(await client.getCommitStatus(owner, repo, headSha));
  } catch (error) {
    return ciUnavailable(error);
  }
}
