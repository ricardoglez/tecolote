/**
 * Adapter de checks de política (`.tecolote.yaml` → `checks[]`), F4.
 *
 * - Parsea el comando sin shell: tokeniza comillas simples/dobles y espacios;
 *   rechaza metacaracteres de shell, asignaciones `VAR=...` y redirecciones.
 * - Allowlist estricta de binarios directos (`tsc`, `sg`, `ast-grep`, `knip`,
 *   `depcruise`, `dependency-cruiser`, `eslint`). Los package managers
 *   (`pnpm`/`npm`/`yarn`) NO están permitidos: ejecutarían scripts del
 *   `package.json` del PR (instalar/red/ejecución arbitraria). Los checks de
 *   policy deben invocar el binario directo (p. ej. `tsc --noEmit`).
 * - No produce diagnósticos (los adapters tipados son los que los generan);
 *   sólo registra cobertura `ran|skipped|unavailable|timed_out`.
 */

import { join } from 'node:path';
import { CoverageStatus } from '../../types/review.types.js';
import type { PolicyCheck } from '../../types/review.types.js';
import { defaultAnalyzerRunner } from './exec.js';
import { dependenciesMissing, fileExists, findExecutableEslintConfig } from './normalize.js';
import type {
  AnalyzerAdapter,
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from './types.js';

/**
 * Executables permitidos en los checks de `.tecolote.yaml`. Sólo binarios
 * directos de análisis estático; ningún package manager ni shell.
 */
const ALLOWED_EXECUTABLES = new Set([
  'tsc',
  'sg',
  'ast-grep',
  'knip',
  'depcruise',
  'dependency-cruiser',
  'eslint',
]);

/** Binarios Node que resuelven dependencias del proyecto y requieren `node_modules`. */
const DEPENDENCY_EXECUTABLES = new Set([
  'tsc',
  'eslint',
  'knip',
  'depcruise',
  'dependency-cruiser',
]);

/**
 * Flags que cargan un config o proyecto, por binario. Sólo aceptan configs de
 * datos relativos (JSON/YAML/package.json). `-p` es `--pattern` en `sg`/
 * `ast-grep` (no config), así que `-p`/`--project` sólo aplica a `tsc`.
 */
const CONFIG_FLAGS_BY_BIN: Record<string, ReadonlySet<string>> = {
  tsc: new Set(['-p', '--project']),
  eslint: new Set(['-c', '--config', '--config-file']),
  sg: new Set(['-c', '--config']),
  'ast-grep': new Set(['-c', '--config']),
  knip: new Set(['-c', '--config']),
  depcruise: new Set(['-c', '--config']),
  'dependency-cruiser': new Set(['-c', '--config']),
};
const CODE_LOADING_FLAGS = new Set([
  '--rulesdir',
  '--plugin',
  '--parser',
  '--require',
  '--loader',
  '-w',
  '--webpack-config',
]);

/** Flags que escriben/modifican archivos o generan artefactos fuera del stdout. */
const WRITE_FLAGS = new Set([
  '--fix',
  '--fix-dry-run',
  '--fix-type',
  '--output-file',
  '--outputFile',
  '-o',
  '--outDir',
  '--outFile',
  '--out',
  '--write',
  '--incremental',
  '--tsBuildInfoFile',
  '--declarationDir',
  '--build',
  '--generateTrace',
  '--cache',
  '--cache-location',
  '--save',
  '--emit',
]);

/** True si el token es un path absoluto, con home o con segmento `..`. */
function isUnsafePathToken(value: string): boolean {
  const normalized = value.replace(/\\/g, '/');
  return (
    normalized.startsWith('/') ||
    normalized.startsWith('~/') ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split('/').includes('..')
  );
}

/**
 * Configs ejecutables que cada binario podría cargar por defecto aunque los
 * args no incluyan `--config`; si existen en el head, el check se salta.
 */
const EXECUTABLE_CONFIGS_BY_BIN: Record<string, string[]> = {
  eslint: [
    '.eslintrc.js',
    '.eslintrc.cjs',
    '.eslintrc.mjs',
    '.eslintrc.ts',
    'eslint.config.js',
    'eslint.config.cjs',
    'eslint.config.mjs',
    'eslint.config.ts',
    'eslint.config.mts',
    'eslint.config.cts',
  ],
  knip: ['knip.js', 'knip.cjs', 'knip.mjs', 'knip.ts'],
  depcruise: ['.dependency-cruiser.js', '.dependency-cruiser.cjs', '.dependency-cruiser.mjs', 'dependency-cruiser.js', 'dependency-cruiser.cjs'],
  'dependency-cruiser': ['.dependency-cruiser.js', '.dependency-cruiser.cjs', '.dependency-cruiser.mjs', 'dependency-cruiser.js', 'dependency-cruiser.cjs'],
};

async function hasExecutableConfigForBin(ctx: AnalyzerContext, bin: string): Promise<boolean> {
  if (bin === 'eslint') {
    return (await findExecutableEslintConfig(ctx.headDir)) !== null;
  }
  const paths = EXECUTABLE_CONFIGS_BY_BIN[bin] ?? [];
  for (const rel of paths) {
    if (await fileExists(join(ctx.headDir, rel))) {
      return true;
    }
  }
  return false;
}

/** Sólo se permiten configs de datos (JSON/YAML/package.json) relativos y dentro del worktree. */
function isSafeDataConfigPath(value: string): boolean {
  const normalized = value.replace(/\\/g, '/');
  if (isUnsafePathToken(value)) {
    return false;
  }
  const base = normalized.split('/').pop() ?? '';
  return (
    base === 'package.json' ||
    base === '.eslintrc' ||
    /\.(?:json|jsonc|ya?ml)$/i.test(base)
  );
}

/**
 * Valida los args de un check de policy: rechaza flags que cargan código
 * ejecutable del PR (p. ej. `--config eslint.config.js`, `--rulesdir`).
 * Los flags de config sólo aceptan JSON/YAML/package.json.
 */
function validatePolicyArgs(bin: string, args: string[]): string | null {
  const configFlags = CONFIG_FLAGS_BY_BIN[bin] ?? new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    const eq = token.indexOf('=');
    let flagName: string;
    let inlineValue: string | undefined;
    if (eq >= 0) {
      flagName = token.slice(0, eq);
      inlineValue = token.slice(eq + 1);
    } else if (/^-[A-Za-z0-9]/.test(token) && !token.startsWith('--') && token.length > 2) {
      // Flag corta con valor pegado: `-o/tmp/x`, `-w../evil.js`, `-p../tsconfig.json`.
      flagName = token.slice(0, 2);
      inlineValue = token.slice(2);
    } else {
      flagName = token;
    }

    if (CODE_LOADING_FLAGS.has(flagName)) {
      return `command not allowed: flag "${flagName}" may load executable code`;
    }
    if (WRITE_FLAGS.has(flagName)) {
      return `command not allowed: write flag "${flagName}" is not allowed in policy checks`;
    }
    if (inlineValue !== undefined && isUnsafePathToken(inlineValue)) {
      return `command not allowed: path "${inlineValue}" escapes the isolated worktree`;
    }
    if (!flagName.startsWith('-') && isUnsafePathToken(token)) {
      return `command not allowed: path "${token}" escapes the isolated worktree`;
    }
    if (!configFlags.has(flagName)) {
      continue;
    }
    const value = inlineValue ?? args[i + 1];
    if (value === undefined || !isSafeDataConfigPath(value)) {
      return `command not allowed: config flag "${token}" must point to a JSON/YAML config; executable configs are not allowed`;
    }
  }
  return null;
}

export type ParsedCommand =
  | { ok: true; bin: string; args: string[] }
  | { ok: false; reason: string };

/** Tokeniza `run` sin shell. Devuelve tokens o un error `unsafe command: ...`. */
function tokenize(
  command: string,
): { ok: true; tokens: string[] } | { ok: false; reason: string } {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (inSingle) {
      if (c === "'") {
        inSingle = false;
      } else {
        current += c;
      }
      continue;
    }
    if (inDouble) {
      if (c === '"') {
        inDouble = false;
      } else if (c === '\\' && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      } else {
        current += c;
      }
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === ' ' || c === '\t') {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    if (';|&><$()`\\\n\r'.includes(c)) {
      return { ok: false, reason: `unsafe command: shell metacharacter "${c}" is not allowed` };
    }
    current += c;
  }
  if (inSingle || inDouble) {
    return { ok: false, reason: 'unsafe command: unterminated quote' };
  }
  if (current !== '') {
    tokens.push(current);
  }
  return { ok: true, tokens };
}

/**
 * Parsea y valida el `run` de un check contra la allowlist. Un comando no
 * permitido devuelve `ok: false` con una razón que empieza por
 * `command not allowed:` o `unsafe command:`.
 */
export function parsePolicyCommand(run: string): ParsedCommand {
  const tokenized = tokenize(run);
  if (!tokenized.ok) {
    return tokenized;
  }
  const tokens = tokenized.tokens;
  if (tokens.length === 0) {
    return { ok: false, reason: 'unsafe command: empty command' };
  }

  for (const token of tokens) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      return {
        ok: false,
        reason: `unsafe command: environment assignment "${token}" is not allowed`,
      };
    }
  }

  const bin = tokens[0];
  if (!ALLOWED_EXECUTABLES.has(bin)) {
    return {
      ok: false,
      reason: `command not allowed: executable "${bin}" is not in the allowlist`,
    };
  }

  const args = tokens.slice(1);
  const argError = validatePolicyArgs(bin, args);
  if (argError !== null) {
    return { ok: false, reason: argError };
  }

  return { ok: true, bin, args };
}

/**
 * Crea el adapter de un check de política. `id` es `check.id`; el check no
 * produce diagnósticos y su `coverage` refleja `ran`/`skipped`/`unavailable`/
 * `timed_out` con la razón correspondiente.
 */
export function createPolicyCheckAdapter(check: PolicyCheck): AnalyzerAdapter {
  const id = check.id;
  const timeoutMs = (check.timeout_seconds ?? 60) * 1000;

  const resolveRunner = (ctx: AnalyzerContext): AnalyzerCommandRunner =>
    ctx.runner ?? defaultAnalyzerRunner;

  const adapter: AnalyzerAdapter = {
    id,

    async version(): Promise<string | null> {
      // Los checks de política no exponen versión propia.
      return null;
    },

    async available(ctx: AnalyzerContext) {
      if (!ctx.runChecks) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'run_checks disabled',
        };
      }
      const parsed = parsePolicyCommand(check.run);
      if (!parsed.ok) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: parsed.reason,
        };
      }
      if (await hasExecutableConfigForBin(ctx, parsed.bin)) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: `command not allowed: executable ${parsed.bin} config present`,
        };
      }
      if (DEPENDENCY_EXECUTABLES.has(parsed.bin) && (await dependenciesMissing(ctx.headDir))) {
        return {
          available: false,
          status: CoverageStatus.Unavailable,
          version: null,
          reason: 'dependencies not installed in isolated worktree',
        };
      }
      return { available: true, version: null };
    },

    async run(ctx: AnalyzerContext) {
      if (!ctx.runChecks) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: 'run_checks disabled' }),
          diagnostics: [],
        };
      }

      const parsed = parsePolicyCommand(check.run);
      if (!parsed.ok) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: parsed.reason }),
          diagnostics: [],
        };
      }
      if (await hasExecutableConfigForBin(ctx, parsed.bin)) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, {
            reason: `command not allowed: executable ${parsed.bin} config present`,
          }),
          diagnostics: [],
        };
      }
      if (DEPENDENCY_EXECUTABLES.has(parsed.bin) && (await dependenciesMissing(ctx.headDir))) {
        return {
          coverage: adapter.coverage(CoverageStatus.Unavailable, {
            reason: 'dependencies not installed in isolated worktree',
          }),
          diagnostics: [],
        };
      }

      const result: AnalyzerCommandResult = await resolveRunner(ctx)(parsed.bin, parsed.args, {
        cwd: ctx.headDir,
        timeoutMs,
      });

      if (result.status === 'unavailable') {
        return {
          coverage: adapter.coverage(CoverageStatus.Unavailable, { reason: result.reason }),
          diagnostics: [],
        };
      }
      if (result.status === 'timed_out') {
        return {
          coverage: adapter.coverage(CoverageStatus.TimedOut, { reason: result.reason }),
          diagnostics: [],
        };
      }

      const reason =
        result.exitCode !== null && result.exitCode !== 0 ? `exit code ${result.exitCode}` : undefined;
      return {
        coverage: adapter.coverage(CoverageStatus.Ran, { reason }),
        diagnostics: [],
      };
    },

    coverage(status, options) {
      return {
        tool: id,
        status,
        ...(options?.version !== null && options?.version !== undefined && { version: options.version }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      };
    },
  };

  return adapter;
}
