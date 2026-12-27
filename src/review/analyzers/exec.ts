/**
 * Ejecución segura y aislada de binarios de analizadores (F4).
 *
 * - Sin shell (`spawn` con `shell: false`); nunca `sh -c`.
 * - Timeout con terminación real del proceso y sus hijos (process group, SIGKILL).
 * - `ENOENT`/`EACCES` ⇒ `unavailable` con razón clara (el pack sigue válido).
 * - stdout/stderr truncados de forma determinista (256 KB).
 * - env sanitizado: sin `GITEA_*` ni secretos; modo offline (sin red intencional).
 *
 * Limitación: sin sandbox de SO no se puede bloquear la red de un binario ya
 * permitido; el env offline desalienta la instalación de dependencias pero no
 * la impide físicamente.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import type { AnalyzerCommandResult, AnalyzerCommandRunner } from './types.js';

/** Máximo de caracteres por stream de salida capturado (determinista). */
export const MAX_OUTPUT_CHARS = 256 * 1024;

/** Recorta determinísticamente a `max` caracteres con un marcador explícito. */
export function truncateOutput(text: string, max = MAX_OUTPUT_CHARS): string {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}\n... (truncated at ${max} chars)`;
}

/**
 * Entorno de hijos sin secretos del proceso padre: quita `GITEA_*` y cualquier
 * variable que contenga TOKEN/SECRET/PASSWORD/CREDENTIAL/API_KEY, y fuerza modo
 * offline (`CI=1`, `npm_config_offline=true`, `YARN_ENABLE_NETWORK=false`).
 */
export function sanitizeAnalyzerEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith('GITEA_')) {
      continue;
    }
    if (/(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY)/i.test(key)) {
      continue;
    }
    if (value !== undefined) {
      env[key] = value;
    }
  }
  env.CI = '1';
  env.npm_config_offline = 'true';
  env.YARN_ENABLE_NETWORK = 'false';
  return env;
}

/** Acumulador de salida con capa de truncado determinista. */
function createAccumulator(max: number): {
  add: (chunk: string) => void;
  result: () => string;
} {
  let value = '';
  let overflow = false;
  return {
    add(chunk: string): void {
      if (overflow) {
        return;
      }
      value += chunk;
      if (value.length > max) {
        overflow = true;
        value = value.slice(0, max);
      }
    },
    result(): string {
      return overflow ? `${value}\n... (truncated at ${max} chars)` : value;
    },
  };
}

/**
 * Ejecutor real por defecto. Devuelve un `AnalyzerCommandResult` normalizado
 * sin lanzar: `unavailable` si el binario falta/no es ejecutable, `timed_out`
 * si excede el timeout (razón `timed out after <N>s`), y `ran` con el exit code
 * real en los demás casos.
 */
export const defaultAnalyzerRunner: AnalyzerCommandRunner = (bin, args, options) =>
  new Promise<AnalyzerCommandResult>((resolve) => {
    const timeoutMs = options.timeoutMs;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    let timedOut = false;
    const outputLimit = options.maxOutputChars ?? MAX_OUTPUT_CHARS;
    const stdout = createAccumulator(outputLimit);
    const stderr = createAccumulator(MAX_OUTPUT_CHARS);

    const finish = (result: AnalyzerCommandResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolve(result);
    };

    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        cwd: options.cwd,
        shell: false,
        detached: process.platform !== 'win32',
        env: sanitizeAnalyzerEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      finish({
        status: 'unavailable',
        exitCode: null,
        stdout: '',
        stderr: '',
        reason: `${bin} unavailable: ${message}`,
      });
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== 'win32' && child.pid !== undefined) {
          // Mata el grupo completo (líder + hijos) para no dejar huérfanos.
          process.kill(-child.pid, 'SIGKILL');
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        // El proceso puede haber terminado entre el timeout y el kill.
      }
      finish({
        status: 'timed_out',
        exitCode: null,
        stdout: stdout.result(),
        stderr: stderr.result(),
        reason: `timed out after ${timeoutMs / 1000}s`,
      });
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => stdout.add(chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => stderr.add(chunk.toString()));

    child.on('error', (error: NodeJS.ErrnoException) => {
      const code = error.code;
      if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR') {
        finish({
          status: 'unavailable',
          exitCode: null,
          stdout: '',
          stderr: '',
          reason: `${bin} unavailable: ${error.message}`,
        });
      } else {
        finish({
          status: 'unavailable',
          exitCode: null,
          stdout: stdout.result(),
          stderr: stderr.result(),
          reason: `${bin} failed to start: ${error.message}`,
        });
      }
    });

    child.on('close', (code: number | null) => {
      if (timedOut) {
        finish({
          status: 'timed_out',
          exitCode: null,
          stdout: stdout.result(),
          stderr: stderr.result(),
          reason: `timed out after ${timeoutMs / 1000}s`,
        });
        return;
      }
      finish({
        status: 'ran',
        exitCode: code,
        stdout: stdout.result(),
        stderr: stderr.result(),
      });
    });
  });
