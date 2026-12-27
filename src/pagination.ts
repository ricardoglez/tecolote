import { PaginationCursor } from './types/pagination.types.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 30;
// Topes del cursor: el cliente puede fabricar el base64; no debe poder pedir
// páginas/lotes arbitrariamente grandes a Gitea. MAX_LIMIT coincide con
// `max_response_items = 50` de Gitea: con un limit mayor la API devuelve 50 y
// `items.length === limit` de `list-prs` nunca se cumple (pierde next_cursor).
export const MAX_PAGE = 10_000;
export const MAX_LIMIT = 50;
// Tope de la lectura de reviews en la reconciliación de publicaciones `unknown`
// (hasta 3 páginas × 50 reviews = 150 bodies por PR); más allá se reconcilia a
// mano.
export const RECONCILE_MAX_PAGES = 3;

interface RawCursor {
  page?: unknown;
  limit?: unknown;
}

export function encode(page: number, limit: number): string {
  const payload = JSON.stringify({ page, limit });
  return Buffer.from(payload, 'utf8').toString('base64');
}

export function decode(cursor: string | undefined): PaginationCursor {
  if (!cursor) {
    return { page: DEFAULT_PAGE, limit: DEFAULT_LIMIT };
  }

  try {
    const decoded = Buffer.from(cursor, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const { page, limit } = parsed as RawCursor;
      if (
        typeof page === 'number' &&
        typeof limit === 'number' &&
        Number.isInteger(page) &&
        Number.isInteger(limit) &&
        page >= 1 &&
        page <= MAX_PAGE &&
        limit >= 1 &&
        limit <= MAX_LIMIT
      ) {
        return { page, limit };
      }
    }
  } catch {
    // fall through to default
  }

  return { page: DEFAULT_PAGE, limit: DEFAULT_LIMIT };
}
