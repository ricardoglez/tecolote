import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_PACK_LIMITS,
  PolicyStatus,
  SymbolsProvider,
  type PolicyCheck,
  type PolicyLimits,
  type PolicyV2Options,
  type ReviewPolicy,
  type ReviewPolicyV2,
} from '../types/review.types.js';

import { parseYamlOrJson } from './yaml-lite.js';

export { parseYamlOrJson } from './yaml-lite.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

const POLICY_FILENAME = '.tecolote.yaml';

/** Campos permitidos en `.tecolote.yaml` v1 (cualquier otro es inválido). */
const ALLOWED_KEYS = new Set(['version', 'symbols', 'checks', 'rules', 'limits']);

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

/* ------------------------------------------------------------------ *
 * Validación del esquema v1.
 * ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function validateCheck(value: unknown, errors: string[]): PolicyCheck | null {
  if (!isRecord(value)) {
    errors.push('checks[] must be a mapping');
    return null;
  }
  if (typeof value.id !== 'string' || value.id === '') {
    errors.push('checks[].id must be a non-empty string');
  }
  if (typeof value.run !== 'string' || value.run === '') {
    errors.push('checks[].run must be a non-empty string');
  }
  if (value.timeout_seconds !== undefined && !isPositiveInteger(value.timeout_seconds)) {
    errors.push('checks[].timeout_seconds must be a positive integer');
  }
  if (value.changed_lines_only !== undefined && typeof value.changed_lines_only !== 'boolean') {
    errors.push('checks[].changed_lines_only must be a boolean');
  }
  return {
    id: String(value.id ?? ''),
    run: String(value.run ?? ''),
    ...(value.timeout_seconds !== undefined && { timeout_seconds: value.timeout_seconds as number }),
    ...(value.changed_lines_only !== undefined && {
      changed_lines_only: value.changed_lines_only as boolean,
    }),
  };
}

/**
 * Valida un objeto ya parseado contra el esquema v1 y devuelve una
 * `ReviewPolicy`. Nunca lanza: ante cualquier error devuelve
 * `status: invalid` con los defaults seguros aplicados.
 */
export function validatePolicyObject(parsed: unknown): ReviewPolicy {
  const errors: string[] = [];
  let symbols: SymbolsProvider = SymbolsProvider.None;
  let checks: PolicyCheck[] = [];
  let rules: string[] = [];
  let limits: PolicyLimits = { ...DEFAULT_PACK_LIMITS };

  if (!isRecord(parsed)) {
    return invalidPolicy('policy must be a mapping');
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_KEYS.has(key)) {
      errors.push(`unknown field: ${key}`);
    }
  }

  const version = parsed.version;
  if (version === undefined) {
    errors.push('missing required field: version');
  } else if (version !== 1) {
    errors.push(`unsupported version: ${JSON.stringify(version)} (expected 1)`);
  }

  if (parsed.symbols !== undefined) {
    if (parsed.symbols === SymbolsProvider.None || parsed.symbols === SymbolsProvider.Codegraph) {
      symbols = parsed.symbols;
    } else {
      errors.push(`symbols must be "none" or "codegraph", got ${JSON.stringify(parsed.symbols)}`);
    }
  }

  if (parsed.checks !== undefined) {
    if (!Array.isArray(parsed.checks)) {
      errors.push('checks must be a list');
    } else {
      const parsedChecks: PolicyCheck[] = [];
      parsed.checks.forEach((check, i) => {
        const result = validateCheck(check, errors);
        if (result) {
          parsedChecks.push(result);
        }
      });
      if (errors.length === 0) {
        checks = parsedChecks;
      }
    }
  }

  if (parsed.rules !== undefined) {
    if (!Array.isArray(parsed.rules) || !parsed.rules.every((r) => typeof r === 'string')) {
      errors.push('rules must be a list of strings');
    } else {
      rules = parsed.rules as string[];
    }
  }

  if (parsed.limits !== undefined) {
    if (!isRecord(parsed.limits)) {
      errors.push('limits must be a mapping');
    } else {
      if (!isPositiveInteger(parsed.limits.max_files)) {
        errors.push('limits.max_files must be a positive integer');
      }
      if (!isPositiveInteger(parsed.limits.max_diff_lines)) {
        errors.push('limits.max_diff_lines must be a positive integer');
      }
      if (errors.length === 0 || !errors.some((e) => e.startsWith('limits.'))) {
        const mf = parsed.limits.max_files;
        const mdl = parsed.limits.max_diff_lines;
        if (isPositiveInteger(mf) && isPositiveInteger(mdl)) {
          limits = { max_files: mf, max_diff_lines: mdl };
        }
      }
    }
  }

  if (errors.length > 0) {
    return invalidPolicy(errors.join('; '));
  }

  return { status: PolicyStatus.Valid, symbols, checks, rules, limits };
}

function invalidPolicy(error: string): ReviewPolicy {
  return {
    status: PolicyStatus.Invalid,
    error,
    symbols: SymbolsProvider.None,
    checks: [],
    rules: [],
    limits: { ...DEFAULT_PACK_LIMITS },
  };
}

/** Política por defecto cuando el archivo no existe (sin error). */
function missingPolicy(): ReviewPolicy {
  return {
    status: PolicyStatus.Missing,
    symbols: SymbolsProvider.None,
    checks: [],
    rules: [],
    limits: { ...DEFAULT_PACK_LIMITS },
  };
}

/** Lee los bytes crudos de `.tecolote.yaml`; `null` si el archivo no existe. */
async function readPolicyBytes(dir: string): Promise<Buffer | null> {
  const policyPath = join(dir, POLICY_FILENAME);
  try {
    return await readFile(policyPath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/** Parsea y valida el texto crudo; nunca lanza por YAML o esquema. */
function parsePolicyText(text: string): ReviewPolicy {
  try {
    return validatePolicyObject(parseYamlOrJson(text));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return invalidPolicy(message);
  }
}

/**
 * Carga y valida `.tecolote.yaml` v1 desde un directorio/worktree.
 *
 * - `missing`: el archivo no existe → defaults seguros, sin error.
 * - `invalid`: YAML malformado, versión no soportada, campo desconocido o tipo
 *   incorrecto → `status: invalid` + error, con defaults seguros (nunca lanza).
 * - `valid`: esquema correcto → campos efectivos.
 */
export async function loadPolicy(dir: string): Promise<ReviewPolicy> {
  const raw = await readPolicyBytes(dir);
  if (raw === null) {
    return missingPolicy();
  }
  return parsePolicyText(raw.toString('utf8'));
}

/**
 * Como `loadPolicy`, pero para pack v2: agrega `source_sha256` = SHA-256 de los
 * bytes crudos de `.tecolote.yaml` (`null` si no hay archivo), calculado antes
 * de parsear. Los bytes salen del blob del head (`git cat-file blob`), no del
 * checkout: un `.gitattributes` con `eol`/filtros no cambia el hash versionado.
 * El hash distingue policies inválidas que colapsan al mismo error de
 * validación (`limits.max_files: 0` vs `-3`).
 */
export async function loadPolicyV2(options: PolicyV2Options): Promise<ReviewPolicyV2> {
  const raw = await readPolicyBlob(options);
  if (raw === null) {
    return { ...missingPolicy(), source_sha256: null };
  }
  const source_sha256 = createHash('sha256').update(raw).digest('hex');
  return { ...parsePolicyText(raw.toString('utf8')), source_sha256 };
}

/** Bytes crudos de `.tecolote.yaml` en el blob del head; `null` si no existe ahí. */
async function readPolicyBlob(options: PolicyV2Options): Promise<Buffer | null> {
  const { headDir, headSha, timeoutMs } = options;
  try {
    const result = (await execFileAsync(
      'git',
      ['cat-file', 'blob', `${headSha}:${POLICY_FILENAME}`],
      {
        cwd: headDir,
        timeout: timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        encoding: 'buffer',
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      },
    )) as unknown as { stdout: Buffer };
    return result.stdout;
  } catch (error) {
    const cause = error as { stderr?: Buffer | string; message?: string };
    const stderr = Buffer.isBuffer(cause.stderr)
      ? cause.stderr.toString('utf8')
      : (cause.stderr ?? '');
    if (/(?:does not exist in|exists on disk, but not in)/.test(stderr)) {
      return null;
    }
    const detail = (stderr || cause.message || 'git cat-file failed').trim();
    throw new Error(detail || 'git cat-file failed');
  }
}
