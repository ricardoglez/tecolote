import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { WorktreeContext, WorktreeOptions } from '../types/review.types.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

/** Reemplaza cualquier aparición del token (si existe) por `<redacted>`. */
function redact(text: string, token?: string): string {
  if (!token) {
    return text;
  }
  return text.split(token).join('<redacted>');
}

/**
 * Configuración de git por variables de entorno para autenticar HTTP(S) con
 * `http.extraHeader` sin exponer el token en la URL, argv ni `.git/config`.
 *
 * Devuelve `{}` si no hay token o si la fuente no es http(s). Las variables
 * resultantes sustituyen a cualquier `GIT_CONFIG_COUNT` previo del entorno;
 * `GIT_CONFIG_NOSYSTEM`/`GIT_CONFIG_GLOBAL` se conservan porque se aplican
 * sobre `process.env`. Equivale al usuario=token que usaba `withToken`
 * (password vacío → `Basic base64("token:")`).
 */
export function gitAuthEnv(source: string, token?: string): NodeJS.ProcessEnv {
  if (!token || !/^https?:\/\//i.test(source)) {
    return {};
  }
  const credentials = Buffer.from(`${token}:`, 'utf8').toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${credentials}`,
  };
}

/** Ejecuta `git` con args (sin shell) y redacta el token de los errores. */
async function runGit(
  args: string[],
  options: { cwd?: string; timeoutMs?: number; token?: string; source?: string },
): Promise<{ stdout: string; stderr: string }> {
  const { cwd, timeoutMs, token, source } = options;
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      timeout: timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        ...gitAuthEnv(source ?? '', token),
      },
    });
    return { stdout, stderr: redact(stderr, token) };
  } catch (error) {
    const cause = error as {
      stdout?: string;
      stderr?: string;
      message?: string;
      killed?: boolean;
      signal?: string;
      code?: number | string;
    };
    const detail = cause.stderr ?? cause.message ?? String(error);
    const clean = redact(detail, token).trim();
    if (cause.killed && (cause.signal === 'SIGTERM' || cause.signal === 'SIGKILL')) {
      throw new Error(`git ${args[0]} timed out after ${(timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000}s`);
    }
    throw new Error(clean || `git ${args[0]} failed`);
  }
}

/** Elimina un directorio de forma idempotente (ignora si ya no existe). */
async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/**
 * Prepara un worktree aislado: clona el repositorio fuente en un directorio
 * temporal, hace checkout detached de `head_sha` y calcula `merge_base` entre
 * `base_sha` y `head_sha`. Nunca toca el checkout del usuario ni el repo fuente.
 *
 * En caso de error, elimina el directorio temporal antes de propagar el error.
 */
export async function createWorktree(options: WorktreeOptions): Promise<WorktreeContext> {
  const { source, baseSha, headSha, token, prNumber, timeoutMs } = options;
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-review-'));

  const gitOptions = { timeoutMs, token, source };

  try {
    // La URL clonada nunca lleva credenciales: la auth va por env (extraHeader).
    await runGit(['clone', '--no-checkout', '--quiet', source, dir], gitOptions);

    const checkoutHead = async (): Promise<void> => {
      await runGit(['checkout', '--detach', '--quiet', headSha], { cwd: dir, ...gitOptions });
    };

    try {
      await checkoutHead();
    } catch (checkoutError) {
      // El head puede no ser alcanzable desde las ramas clonadas (fork, rama
      // borrada tras mergear). Intenta traer el SHA directo y luego la ref de PR.
      let fetched = false;
      try {
        await runGit(['fetch', '--quiet', 'origin', headSha], { cwd: dir, ...gitOptions });
        fetched = true;
      } catch {
        // sigue con refs/pull/<n>/head si conocemos el número de PR
      }
      if (!fetched && prNumber !== undefined) {
        try {
          await runGit(
            ['fetch', '--quiet', 'origin', `refs/pull/${prNumber}/head`],
            { cwd: dir, ...gitOptions },
          );
          fetched = true;
        } catch {
          // sin ref de PR accesible: propaga el error original del checkout
        }
      }
      if (!fetched) {
        throw checkoutError;
      }
      await checkoutHead();
    }

    const mergeBaseResult = await runGit(['merge-base', baseSha, headSha], {
      cwd: dir,
      ...gitOptions,
    });
    const mergeBase = mergeBaseResult.stdout.trim();
    if (!mergeBase) {
      throw new Error(
        `git merge-base returned no result for base ${baseSha} and head ${headSha}`,
      );
    }

    return {
      path: dir,
      baseSha,
      headSha,
      mergeBase,
      cleanup: () => removeDir(dir),
    };
  } catch (error) {
    await removeDir(dir).catch(() => {});
    throw error;
  }
}

/** Elimina el directorio temporal de un worktree (idempotente). */
export async function cleanupWorktree(ctx: WorktreeContext): Promise<void> {
  await ctx.cleanup();
}

/**
 * Ejecuta `fn` con un worktree preparado y garantiza la limpieza del directorio
 * temporal tanto en éxito como en error.
 */
export async function withWorktree<T>(
  options: WorktreeOptions,
  fn: (ctx: WorktreeContext) => Promise<T>,
): Promise<T> {
  const ctx = await createWorktree(options);
  try {
    return await fn(ctx);
  } finally {
    await ctx.cleanup();
  }
}
