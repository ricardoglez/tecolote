/**
 * Adapter opcional `knip` (F4): detecta config (`knip.*` o clave `knip` en
 * `package.json`), ejecuta `knip --reporter json --no-progress` en el worktree
 * y normaliza exports/archivos/dependencias muertos a `Diagnostic` filtrando a
 * líneas cambiadas.
 */

import { join } from 'node:path';
import { CoverageStatus, DiagnosticSeverity } from '../../types/review.types.js';
import type { ChangedFile, Diagnostic } from '../../types/review.types.js';
import { defaultAnalyzerRunner } from './exec.js';
import {
  computeFingerprint,
  dependenciesMissing,
  fileExists,
  filterToChangedLines,
  firstChangedNewLine,
  normalizeDiagnosticPath,
  readJsonField,
} from './normalize.js';
import type {
  AnalyzerAdapter,
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from './types.js';

export const KNIP_ID = 'knip';
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Config de knip detectada en la raíz del head (orden de preferencia).
 *
 * Contrato de seguridad: sólo configs de datos (JSON/YAML y la clave `knip`
 * de un `package.json` JSON válido). `knip.js/.cjs/.mjs/.ts` es código
 * ejecutable del PR y queda EXCLUIDO.
 */
const CONFIG_PATHS = ['knip.json', 'knip.jsonc', 'knip.yaml', 'knip.yml'];
/** Configs ejecutables de knip: nunca deben cargarse en `run_checks`. */
const EXECUTABLE_CONFIG_PATHS = ['knip.js', 'knip.cjs', 'knip.mjs', 'knip.ts'];

/** Categorías de issue que se normalizan como `knip/dependency`. */
const DEPENDENCY_CATEGORIES = new Set([
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
  'unlisted',
  'binaries',
  'unresolved',
  'duplicates',
]);

/** Mensaje determinista por categoría de issue. */
const CATEGORY_MESSAGES: Record<string, string> = {
  files: 'Unused file: {name}',
  exports: 'Unused export: {name}',
  types: 'Unused export: {name}',
  enumMembers: 'Unused enum member: {name}',
  dependencies: 'Unused dependency: {name}',
  devDependencies: 'Unused dev dependency: {name}',
  optionalPeerDependencies: 'Unused dependency: {name}',
  unlisted: 'Unlisted dependency: {name}',
  binaries: 'Unused binary: {name}',
  unresolved: 'Unresolved: {name}',
  duplicates: 'Duplicate dependency: {name}',
};

/** Entrada flexible de un issue/categoría: string o `{ name, line?, col? }`. */
interface KnipEntry {
  name?: unknown;
  line?: unknown;
  col?: unknown;
}

interface KnipIssue {
  file?: unknown;
  [category: string]: unknown;
}

interface KnipOutput {
  files?: unknown;
  issues?: unknown;
}

function ruleIdForCategory(category: string): string {
  if (category === 'files') {
    return 'knip/file';
  }
  if (category === 'exports' || category === 'types') {
    return 'knip/export';
  }
  if (category === 'enumMembers') {
    return 'knip/enum-member';
  }
  if (DEPENDENCY_CATEGORIES.has(category)) {
    return 'knip/dependency';
  }
  return `knip/${category}`;
}

function messageForCategory(category: string, name: string): string {
  const template = CATEGORY_MESSAGES[category];
  if (template !== undefined) {
    return template.replace('{name}', name);
  }
  return `${category}: ${name}`;
}

/** Normaliza una entrada (string u objeto) a `{ name, line }` o `null`.
 * `line` es `null` cuando la entrada no trae línea explícita (el caller la
 * ancla con `firstChangedNewLine` o cae a 1). */
function normalizeEntry(value: unknown): { name: string; line: number | null } | null {
  if (typeof value === 'string') {
    return value === '' ? null : { name: value, line: null };
  }
  if (typeof value === 'object' && value !== null) {
    const entry = value as KnipEntry;
    if (typeof entry.name !== 'string' || entry.name === '') {
      return null;
    }
    const line =
      typeof entry.line === 'number' && Number.isInteger(entry.line) && entry.line >= 1
        ? entry.line
        : null;
    return { name: entry.name, line };
  }
  return null;
}

function makeKnipDiagnostic(options: {
  ruleId: string;
  path: string;
  line: number;
  message: string;
  exitCode: number;
}): Diagnostic {
  return {
    tool: KNIP_ID,
    rule_id: options.ruleId,
    path: options.path,
    line: options.line,
    severity: DiagnosticSeverity.Warning,
    message: options.message,
    fingerprint: computeFingerprint({
      tool: KNIP_ID,
      path: options.path,
      rule_id: options.ruleId,
      line: options.line,
      severity: DiagnosticSeverity.Warning,
      message: options.message,
    }),
    exit_code: options.exitCode,
  };
}

/**
 * Parsea el stdout JSON de `knip --reporter json` a diagnósticos normalizados.
 * Devuelve `null` si la salida no es JSON o no es un objeto (`parse_failed`).
 */
function parseKnipOutput(
  stdout: string,
  headDir: string,
  exitCode: number,
  changedFiles: ChangedFile[],
): Diagnostic[] | null {
  const diagnostics: Diagnostic[] = [];
  const text = stdout.replace(/^\uFEFF/, '').trim();
  if (text === '') {
    // El reporter JSON siempre imprime un documento: stdout vacío con exit ≠ 0
    // es un analyzer que murió antes de imprimirlo (parse_failed), no «limpio».
    return exitCode === 0 ? diagnostics : null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const output = parsed as KnipOutput;

  if (Array.isArray(output.files)) {
    for (const entry of output.files) {
      const normalized = normalizeEntry(entry);
      if (normalized === null) {
        continue;
      }
      const path = normalizeDiagnosticPath(normalized.name, headDir);
      const line = normalized.line ?? firstChangedNewLine(changedFiles, path) ?? 1;
      diagnostics.push(
        makeKnipDiagnostic({
          ruleId: 'knip/file',
          path,
          line,
          message: `Unused file: ${path}`,
          exitCode,
        }),
      );
    }
  }

  if (Array.isArray(output.issues)) {
    for (const issue of output.issues) {
      if (typeof issue !== 'object' || issue === null) {
        continue;
      }
      const typed = issue as KnipIssue;
      const file = typeof typed.file === 'string' && typed.file !== '' ? typed.file : '';
      const path = file === '' ? '' : normalizeDiagnosticPath(file, headDir);

      for (const [category, values] of Object.entries(typed)) {
        if (category === 'file' || !Array.isArray(values)) {
          continue;
        }
        const ruleId = ruleIdForCategory(category);
        for (const value of values) {
          const normalized = normalizeEntry(value);
          if (normalized === null) {
            continue;
          }
          const line = normalized.line ?? firstChangedNewLine(changedFiles, path) ?? 1;
          diagnostics.push(
            makeKnipDiagnostic({
              ruleId,
              path,
              line,
              message: messageForCategory(category, normalized.name),
              exitCode,
            }),
          );
        }
      }
    }
  }

  return diagnostics;
}

/** Devuelve el config de datos detectado (path relativo o `package.json`), o null. */
async function detectDataConfig(ctx: AnalyzerContext): Promise<string | null> {
  for (const rel of CONFIG_PATHS) {
    if (await fileExists(join(ctx.headDir, rel))) {
      return rel;
    }
  }
  const hasPackageConfig = (await readJsonField(join(ctx.headDir, 'package.json'), 'knip')) !== undefined;
  return hasPackageConfig ? 'package.json' : null;
}

/** Detección por filesystem (sin spawn): config `knip.*` de datos o clave `knip`. */
async function detectConfig(ctx: AnalyzerContext): Promise<boolean> {
  return (await detectDataConfig(ctx)) !== null;
}

async function hasExecutableConfig(ctx: AnalyzerContext): Promise<boolean> {
  for (const rel of EXECUTABLE_CONFIG_PATHS) {
    if (await fileExists(join(ctx.headDir, rel))) {
      return true;
    }
  }
  return false;
}

/** Crea el adapter `knip`. */
export function createKnipAdapter(): AnalyzerAdapter {
  const adapter: AnalyzerAdapter = {
    id: KNIP_ID,

    configured: detectConfig,

    async version(ctx: AnalyzerContext): Promise<string | null> {
      if (!ctx.runChecks) {
        return null;
      }
      const result = await runKnip(ctx, ['--version']);
      if (result.status !== 'ran') {
        return null;
      }
      return (result.stdout.split(/\r?\n/)[0] ?? '').trim() || null;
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
      if (!(await detectConfig(ctx))) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'no knip config',
        };
      }
      if (await hasExecutableConfig(ctx)) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'executable knip config is not allowed',
        };
      }
      if (await dependenciesMissing(ctx.headDir)) {
        return {
          available: false,
          status: CoverageStatus.Unavailable,
          version: null,
          reason: 'dependencies not installed in isolated worktree',
        };
      }
      const result = await runKnip(ctx, ['--version']);
      if (result.status === 'ran') {
        return {
          available: true,
          version: (result.stdout.split(/\r?\n/)[0] ?? '').trim() || null,
        };
      }
      return {
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: result.reason ?? 'knip is not executable',
      };
    },

    async run(ctx: AnalyzerContext) {
      if (!ctx.runChecks) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: 'run_checks disabled' }),
          diagnostics: [],
        };
      }
      if (!(await detectConfig(ctx))) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: 'no knip config' }),
          diagnostics: [],
        };
      }
      if (await hasExecutableConfig(ctx)) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, {
            reason: 'executable knip config is not allowed',
          }),
          diagnostics: [],
        };
      }
      if (await dependenciesMissing(ctx.headDir)) {
        return {
          coverage: adapter.coverage(CoverageStatus.Unavailable, {
            reason: 'dependencies not installed in isolated worktree',
          }),
          diagnostics: [],
        };
      }

      const configRel = await detectDataConfig(ctx);
      const version = ctx.preflightVersion !== undefined ? ctx.preflightVersion : await adapter.version(ctx);
      const configArgs = configRel !== null && configRel !== 'package.json' ? ['--config', configRel] : [];
      const result = await runKnip(ctx, [...configArgs, '--reporter', 'json', '--no-progress']);

      if (result.status === 'unavailable') {
        return {
          coverage: adapter.coverage(CoverageStatus.Unavailable, { version, reason: result.reason }),
          diagnostics: [],
        };
      }
      if (result.status === 'timed_out') {
        return {
          coverage: adapter.coverage(CoverageStatus.TimedOut, { version, reason: result.reason }),
          diagnostics: [],
        };
      }

      const exitCode = result.exitCode ?? 0;
      const parsedOutput = parseKnipOutput(result.stdout, ctx.headDir, exitCode, ctx.changedFiles);
      if (parsedOutput === null) {
        return {
          coverage: adapter.coverage(CoverageStatus.ParseFailed, {
            version,
            reason: 'knip output is not valid JSON',
          }),
          diagnostics: [],
        };
      }
      const diagnostics = filterToChangedLines(parsedOutput, ctx.changedFiles);
      return {
        coverage: adapter.coverage(CoverageStatus.Ran, { version, reason: 'changed_lines_only' }),
        diagnostics,
      };
    },

    coverage(status, options) {
      return {
        tool: KNIP_ID,
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      };
    },
  };

  async function runKnip(ctx: AnalyzerContext, args: string[]): Promise<AnalyzerCommandResult> {
    const runner: AnalyzerCommandRunner = ctx.runner ?? defaultAnalyzerRunner;
    return runner('knip', args, { cwd: ctx.headDir, timeoutMs: ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  }

  return adapter;
}
