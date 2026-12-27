import { isAbsolute, normalize } from 'node:path';
import { ValidationError } from '../errors.js';
import type {
  EvidenceEntry,
  EvidenceRequest,
  ResolvedEvidenceRequest,
} from '../types/review.types.js';
import { readBlobAt, sha256Hex } from './content-hash.js';

/**
 * Evidencia acotada de `get_review_evidence` (change `version-review-evidence`,
 * ARQ-3). Lee líneas exactas de un snapshot de PR directamente de los blobs de
 * git (`new` = head, `old` = merge-base), nunca del checkout, porque `old` vive
 * en el merge-base y el checkout está en el head.
 *
 * Sin `process.env` ni `Date`: todo lo volátil entra por parámetros
 * (`cwd`/`timeoutMs`), igual que `content-hash.ts`.
 */

/** Máximo de requests por llamada (tope validado en el dominio, no en zod). */
export const MAX_EVIDENCE_REQUESTS = 50;

/** Máximo de líneas por rango de evidencia (tope validado en el dominio). */
export const MAX_EVIDENCE_RANGE_LINES = 400;

/** Valida y normaliza los requests: aplica defaults y rechaza topes/rangos. */
export function normalizeEvidenceRequests(
  requests: readonly EvidenceRequest[],
): ResolvedEvidenceRequest[] {
  const count = requests.length;
  if (count === 0) {
    throw new ValidationError('requests: at least 1 request is required');
  }
  if (count > MAX_EVIDENCE_REQUESTS) {
    throw new ValidationError(
      `requests: ${count} exceeds the maximum of ${MAX_EVIDENCE_REQUESTS} requests`,
    );
  }

  return requests.map((request) => {
    assertSafeEvidencePath(request.path);
    const path = normalize(request.path);
    // `normalize` conserva un `/` final (`./` → `./`, `src/` → `src/`): un
    // path que colapsa a la raíz o que termina en `/` (forma de directorio) no
    // es un archivo, y `git ls-tree` lo acepta mientras `cat-file` falla.
    // Rechazarlo aquí da el error de dominio en vez de un `fatal` de git.
    if (path === '' || path === '.' || path.endsWith('/')) {
      throw new ValidationError(`invalid path: ${JSON.stringify(request.path)}`);
    }

    if (request.side !== undefined && request.side !== 'new' && request.side !== 'old') {
      throw new ValidationError(`invalid side ${JSON.stringify(request.side)}`);
    }

    if (!Number.isInteger(request.line) || request.line < 1) {
      throw new ValidationError(`line must be a positive integer (got ${JSON.stringify(request.line)})`);
    }

    const endLine = request.end_line ?? request.line;
    if (!Number.isInteger(endLine) || endLine < 1) {
      throw new ValidationError(
        `end_line must be a positive integer (got ${JSON.stringify(request.end_line)})`,
      );
    }

    if (endLine < request.line) {
      throw new ValidationError(`invalid range: ${path} lines ${request.line}-${endLine}`);
    }

    const span = endLine - request.line + 1;
    if (span > MAX_EVIDENCE_RANGE_LINES) {
      throw new ValidationError(
        `range too long: ${path} lines ${request.line}-${endLine} spans ${span} lines (max ${MAX_EVIDENCE_RANGE_LINES})`,
      );
    }

    return {
      path,
      side: request.side ?? 'new',
      line: request.line,
      end_line: endLine,
    };
  });
}

/**
 * Rechaza paths que no son una ruta relativa segura dentro del snapshot:
 * vacío, con byte nulo, absoluto, o con cualquier segmento `..` (antes de
 * normalizar: `src/../app.ts` no escapa del snapshot pero tampoco es una
 * ruta relativa válida y se rechaza). El path devuelto por
 * `normalizeEvidenceRequests` es el canónico; esta función se usa también
 * como defensa sobre ese canónico en `readEvidenceEntries`.
 */
export function assertSafeEvidencePath(path: string): void {
  if (typeof path !== 'string' || path.length === 0) {
    throw new ValidationError(`invalid path: ${JSON.stringify(path)}`);
  }
  if (path.includes('\0')) {
    throw new ValidationError(`invalid path: ${JSON.stringify(path)}`);
  }
  if (isAbsolute(path)) {
    throw new ValidationError(`invalid path: ${JSON.stringify(path)}`);
  }
  if (path.split('/').includes('..')) {
    throw new ValidationError(`invalid path: ${JSON.stringify(path)}`);
  }
}

/** Cuenta de líneas real: un salto de línea final no crea una línea fantasma. */
function countLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  const lines = content.split('\n');
  return content.endsWith('\n') ? lines.length - 1 : lines.length;
}

/** Líneas `line..end_line` (1-based, inclusivas) unidas con `\n`, sin salto final. */
function extractLines(content: string, line: number, endLine: number): string {
  return content.split('\n').slice(line - 1, endLine).join('\n');
}

/**
 * Lee, para cada request, el blob del lado pedido y devuelve `{path, side,
 * line, end_line, quote, content_sha256}`. El `quote` contiene sólo el rango
 * pedido (nunca más líneas) y `content_sha256` es el SHA-256 del archivo
 * completo del lado consultado.
 */
export async function readEvidenceEntries(options: {
  headDir: string;
  headSha: string;
  mergeBase: string;
  requests: readonly ResolvedEvidenceRequest[];
  timeoutMs?: number;
}): Promise<EvidenceEntry[]> {
  const { headDir, headSha, mergeBase, requests, timeoutMs } = options;
  const entries: EvidenceEntry[] = [];

  for (const request of requests) {
    assertSafeEvidencePath(request.path);

    const rev = request.side === 'new' ? headSha : mergeBase;
    const blob = await readBlobAt(headDir, rev, request.path, timeoutMs);
    if (blob === null) {
      throw new ValidationError(`no blob at ${request.side} for ${request.path}`);
    }

    const content = blob.toString('utf8');
    const lineCount = countLines(content);
    if (request.line > lineCount || request.end_line > lineCount) {
      throw new ValidationError(
        `line out of range: ${request.path} (${request.side}) has ${lineCount} lines, requested ${request.line}-${request.end_line}`,
      );
    }

    entries.push({
      path: request.path,
      side: request.side,
      line: request.line,
      end_line: request.end_line,
      quote: extractLines(content, request.line, request.end_line),
      content_sha256: sha256Hex(blob),
    });
  }

  return entries;
}
