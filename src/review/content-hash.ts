import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  ChangedFileContentHashes,
  ChangedFileHashesOptions,
} from '../types/review.types.js';

/**
 * Hashes de contenido por archivo para el pack v2 (change
 * `version-review-evidence`, ARQ-3). Se calculan con `git cat-file blob`
 * sobre el worktree aislado: el blob de git es el contenido exacto (sin
 * depender de la codificación del checkout) y no se copia el archivo al pack.
 * El hash es SHA-256 del contenido, no el OID SHA-1 de git.
 */

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

function errorDetail(error: unknown): { stderr: string; message: string } {
  const cause = error as { stderr?: Buffer | string; message?: string };
  const stderr = Buffer.isBuffer(cause.stderr)
    ? cause.stderr.toString('utf8')
    : (cause.stderr ?? '');
  return { stderr, message: cause.message ?? '' };
}

/**
 * `true` sólo si `<rev>:<path>` es un blob. Devuelve `false` si el path no
 * existe o si el entry no es un blob (gitlink de submódulo, árbol).
 */
async function isBlobAt(
  cwd: string,
  rev: string,
  path: string,
  timeoutMs?: number,
): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('git', ['ls-tree', rev, '--', path], {
      cwd,
      timeout: timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      env: gitEnv(),
    });
    const line = stdout.split('\n').find((candidate) => candidate.length > 0);
    if (line === undefined) {
      return false;
    }
    // Formato: `<mode> SP <type> SP <object> TAB <file>`.
    return line.split(/\s+/)[1] === 'blob';
  } catch (error) {
    const { stderr, message } = errorDetail(error);
    const detail = (stderr || message || 'git ls-tree failed').trim();
    throw new Error(detail || 'git ls-tree failed');
  }
}

/**
 * Bytes del blob `<rev>:<path>`, o `null` si no existe en `rev` o el entry no
 * es un blob (gitlink de submódulo, árbol). Confirma el tipo con
 * `git ls-tree` y luego lee el contenido con `git cat-file blob`. Cualquier
 * otro error de git se propaga con el detalle redactado.
 */
export async function readBlobAt(
  cwd: string,
  rev: string,
  path: string,
  timeoutMs?: number,
): Promise<Buffer | null> {
  if (!(await isBlobAt(cwd, rev, path, timeoutMs))) {
    return null;
  }
  try {
    const result = (await execFileAsync('git', ['cat-file', 'blob', `${rev}:${path}`], {
      cwd,
      timeout: timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      encoding: 'buffer',
      env: gitEnv(),
    })) as unknown as { stdout: Buffer };
    return result.stdout;
  } catch (error) {
    const { stderr, message } = errorDetail(error);
    const detail = (stderr || message || 'git cat-file failed').trim();
    throw new Error(detail || 'git cat-file failed');
  }
}

/** SHA-256 (hex) de un contenido crudo. */
export function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

/** SHA-256 del blob `<rev>:<path>`, o `null` si no hay blob en `rev`. */
async function blobSha256OrNull(
  cwd: string,
  rev: string,
  path: string,
  timeoutMs?: number,
): Promise<string | null> {
  const blob = await readBlobAt(cwd, rev, path, timeoutMs);
  return blob === null ? null : sha256Hex(blob);
}

/**
 * Devuelve, para cada path pedido, el SHA-256 del blob en el head (`null` si
 * el archivo fue borrado) y en el merge-base (`null` si es nuevo). Un lado sin
 * blob (gitlink de submódulo, árbol/typechange) da `null`; cualquier otro
 * error de git se propaga.
 */
export async function computeChangedFileContentHashes(
  options: ChangedFileHashesOptions,
): Promise<ChangedFileContentHashes[]> {
  const { headDir, headSha, mergeBase, paths, timeoutMs } = options;
  const hashes: ChangedFileContentHashes[] = [];

  for (const path of paths) {
    hashes.push({
      path,
      head_content_sha256: await blobSha256OrNull(headDir, headSha, path, timeoutMs),
      merge_base_content_sha256: await blobSha256OrNull(headDir, mergeBase, path, timeoutMs),
    });
  }

  return hashes;
}
