/**
 * Adapter opcional `eslint` (F4): detecta config (`.eslintrc*`,
 * `eslint.config.*` o `eslintConfig` en `package.json`), ejecuta
 * `eslint --format json <archivos aplicables>` en el worktree y normaliza los
 * mensajes filtrando a líneas cambiadas.
 */

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ChangedFileStatus,
  CoverageStatus,
  DiagnosticSeverity,
} from '../../types/review.types.js';
import type { Diagnostic } from '../../types/review.types.js';
import { defaultAnalyzerRunner } from './exec.js';
import {
  computeFingerprint,
  fileExists,
  filterToChangedLines,
  findEslintDataConfigFiles,
  findExecutableEslintConfig,
  normalizeDiagnosticPath,
  readJsonField,
} from './normalize.js';
import type {
  AnalyzerAdapter,
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from './types.js';
import {
  findBalancedEnd,
  skipQuotedText,
  splitTopLevel,
  stripYamlComments,
  unquoteScalar,
  yamlLineIndent,
} from '../yaml-lite.js';

export const ESLINT_ID = 'eslint';
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Config de eslint detectada en la raíz del head (orden de preferencia).
 *
 * Contrato de seguridad: sólo configs de datos (JSON/YAML y `eslintConfig` en
 * `package.json`). Los configs JS/TS (`.eslintrc.js/.cjs`, `eslint.config.*`)
 * son código ejecutable del PR y quedan EXCLUIDOS: un repo que sólo los tenga
 * se reporta `skipped` `no eslint config`.
 */
const CONFIG_PATHS = ['.eslintrc', '.eslintrc.json', '.eslintrc.yaml', '.eslintrc.yml'];

/** Extensiones de archivo que eslint puede lint (sin borrados ni binarios). */
const ESLINT_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

/** Mensaje de un archivo en `eslint --format json`. */
interface EslintMessage {
  ruleId?: unknown;
  severity?: unknown;
  message?: unknown;
  line?: unknown;
  endLine?: unknown;
}

interface EslintFileResult {
  filePath?: unknown;
  messages?: unknown;
}

function hasEslintExtension(path: string): boolean {
  return ESLINT_EXTENSIONS.some((ext) => path.endsWith(ext));
}

/** Normaliza un mensaje de eslint a `Diagnostic`. */
function normalizeMessage(
  value: unknown,
  filePath: string,
  headDir: string,
  exitCode: number,
): Diagnostic | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const message = value as EslintMessage;

  const severity: DiagnosticSeverity =
    typeof message.severity === 'number'
      ? message.severity === 2
        ? DiagnosticSeverity.Error
        : DiagnosticSeverity.Warning
      : DiagnosticSeverity.Warning;
  const ruleId =
    typeof message.ruleId === 'string' && message.ruleId !== ''
      ? message.ruleId
      : 'eslint/parse-error';
  const line =
    typeof message.line === 'number' && Number.isInteger(message.line) && message.line >= 1
      ? message.line
      : 1;
  const normalizedMessage = typeof message.message === 'string' ? message.message.trim() : '';
  const path = normalizeDiagnosticPath(filePath, headDir);

  const endLine =
    typeof message.endLine === 'number' &&
    Number.isInteger(message.endLine) &&
    message.endLine > line
      ? message.endLine
      : undefined;

  return {
    tool: ESLINT_ID,
    rule_id: ruleId,
    path,
    line,
    ...(endLine !== undefined && { end_line: endLine }),
    severity,
    message: normalizedMessage,
    fingerprint: computeFingerprint({
      tool: ESLINT_ID,
      path,
      rule_id: ruleId,
      line,
      end_line: endLine,
      severity,
      message: normalizedMessage,
    }),
    exit_code: exitCode,
  };
}

/**
 * Parsea el array JSON de `eslint --format json` a diagnósticos normalizados.
 * Devuelve `null` si la salida no es JSON válido o no es un array (salida
 * truncada/malformada): eso es `parse_failed`, nunca `ran` con cero hallazgos.
 */
function parseEslintOutput(stdout: string, headDir: string, exitCode: number): Diagnostic[] | null {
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
  if (!Array.isArray(parsed)) {
    return null;
  }

  for (const fileResult of parsed) {
    if (typeof fileResult !== 'object' || fileResult === null) {
      continue;
    }
    const typed = fileResult as EslintFileResult;
    if (typeof typed.filePath !== 'string' || !Array.isArray(typed.messages)) {
      continue;
    }
    for (const rawMessage of typed.messages) {
      const diagnostic = normalizeMessage(rawMessage, typed.filePath, headDir, exitCode);
      if (diagnostic !== null) {
        diagnostics.push(diagnostic);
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
  const hasPackageConfig =
    (await readJsonField(join(ctx.headDir, 'package.json'), 'eslintConfig')) !== undefined;
  return hasPackageConfig ? 'package.json' : null;
}

/** Detección por filesystem (sin spawn): config eslint de datos o `eslintConfig`. */
async function detectConfig(ctx: AnalyzerContext): Promise<boolean> {
  return (await detectDataConfig(ctx)) !== null;
}

/** True si el head contiene algún config ejecutable de eslint (JS/TS), incluso anidado. */
async function hasExecutableConfig(ctx: AnalyzerContext): Promise<boolean> {
  return (await findExecutableEslintConfig(ctx.headDir)) !== null;
}

/**
 * Keys cuyo valores hacen que ESLint resuelva/cargue un módulo o config.
 * Política cerrada: ESLint sólo puede correr reglas core con el parser
 * incluido (`espree`); cualquier otro contenido en estas keys ⇒ skipped.
 */
const MODULE_LOADING_KEYS = new Set(['extends', 'plugins', 'parser', 'processor']);

/** Keys prohibidas con cualquier valor (`plugins`, `processor`). */
const FORBIDDEN_CONFIG_KEYS = new Set(['plugins', 'processor']);

/** True si el valor de `parser` está permitido (ausente o `espree`). */
function isAllowedParserValue(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'espree';
}

/** True si el valor de `extends` está permitido (sólo builtins `eslint:*`). */
function isAllowedExtendsValue(value: unknown): boolean {
  return typeof value === 'string' && /^eslint:/i.test(value.trim());
}

/**
 * True si el valor de una key que carga módulos viola la política cerrada:
 * `plugins`/`processor` prohibidos con cualquier valor; `parser` sólo
 * ausente o `espree`; `extends` sólo valores `eslint:*` (escalar o lista).
 */
function isUnsafeModuleValue(key: string, value: unknown): boolean {
  if (FORBIDDEN_CONFIG_KEYS.has(key)) {
    return true;
  }
  if (key === 'parser') {
    return !isAllowedParserValue(value);
  }
  if (key === 'extends') {
    if (Array.isArray(value)) {
      return value.some((item) => !isAllowedExtendsValue(item));
    }
    return !isAllowedExtendsValue(value);
  }
  return true;
}

/** Revisa recursivamente las keys que cargan módulos en un config de datos. */
function inspectConfigObject(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(inspectConfigObject);
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (MODULE_LOADING_KEYS.has(key) && isUnsafeModuleValue(key, child)) {
      return true;
    }
    if (typeof child === 'object' && child !== null && inspectConfigObject(child)) {
      return true;
    }
  }
  return false;
}

interface YamlConfigInspection {
  unsafe: boolean;
}

/**
 * Heurística YAML sin parser: inspecciona sólo keys que resuelven módulos
 * (`extends`/`plugins`/`parser`/`processor`) en estilo bloque o flow
 * (mappings `{...}`, listas `[...]` inline o multilínea, keys entrecomilladas)
 * bajo la política cerrada (sólo `extends: eslint:*` y `parser: espree`).
 */
function inspectYamlConfig(text: string): YamlConfigInspection {
  const checkCandidate = (key: string, raw: string): boolean => {
    if (FORBIDDEN_CONFIG_KEYS.has(key)) {
      return true;
    }
    const candidate = unquoteScalar(raw);
    return isUnsafeModuleValue(key, candidate);
  };
  const clean = stripYamlComments(text);
  const isKeyStart = (i: number): boolean => {
    let j = i - 1;
    while (j >= 0 && (clean[j] === ' ' || clean[j] === '\t')) {
      j -= 1;
    }
    if (j < 0) {
      return true;
    }
    const prev = clean[j];
    if (prev === '\n' || prev === '{' || prev === ',' || prev === '[') {
      return true;
    }
    if (prev === '-') {
      return j === 0 || /[\s\n[{,]/.test(clean[j - 1]);
    }
    return false;
  };

  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (/\s/.test(c) || '{}[],-'.includes(c)) {
      continue;
    }
    if ((c === '"' || c === "'") && !isKeyStart(i)) {
      i = skipQuotedText(clean, i);
      continue;
    }
    if (!isKeyStart(i)) {
      continue;
    }
    // Leer nombre de key (quoted o unquoted).
    let key = '';
    let j = i;
    if (c === '"' || c === "'") {
      const quote = c;
      j += 1;
      while (j < clean.length && clean[j] !== quote) {
        if (quote === "'" && clean[j] === "'" && clean[j + 1] === "'") {
          key += "'";
          j += 2;
          continue;
        }
        if (quote === '"' && clean[j] === '\\' && j + 1 < clean.length) {
          key += clean[j + 1];
          j += 2;
          continue;
        }
        key += clean[j];
        j += 1;
      }
      j += 1;
    } else {
      while (j < clean.length && !/[\s:,{}[\]]/.test(clean[j])) {
        key += clean[j];
        j += 1;
      }
    }
    let k = j;
    while (k < clean.length && (clean[k] === ' ' || clean[k] === '\t')) {
      k += 1;
    }
    if (clean[k] !== ':' || !MODULE_LOADING_KEYS.has(key)) {
      i = Math.max(i, j - 1);
      continue;
    }
    if (FORBIDDEN_CONFIG_KEYS.has(key)) {
      return { unsafe: true };
    }
    let v = k + 1;
    while (v < clean.length && (clean[v] === ' ' || clean[v] === '\t')) {
      v += 1;
    }
    if (v >= clean.length || clean[v] === '\n') {
      // Lista en bloque (items `- valor`) bajo esta key.
      const keyIndent = yamlLineIndent(clean, i);
      let lineBreak = clean.indexOf('\n', v);
      while (lineBreak !== -1) {
        const nextBreak = clean.indexOf('\n', lineBreak + 1);
        const lineEnd = nextBreak === -1 ? clean.length : nextBreak;
        const lineText = clean.slice(lineBreak + 1, lineEnd);
        const trimmed = lineText.trim();
        if (trimmed === '') {
          lineBreak = nextBreak;
          continue;
        }
        const indent = lineText.length - lineText.trimStart().length;
        const isSequenceItem = trimmed === '-' || trimmed.startsWith('- ');
        if (isSequenceItem) {
          if (indent < keyIndent) {
            break;
          }
          const afterDash = trimmed.slice(1).trim();
          if (
            afterDash !== '' &&
            !/^[A-Za-z0-9_"'.-]+\s*:/.test(afterDash) &&
            checkCandidate(key, afterDash)
          ) {
            return { unsafe: true };
          }
          lineBreak = nextBreak;
          continue;
        }
        if (indent > keyIndent && !/^[A-Za-z0-9_"'.-]+\s*:/.test(trimmed)) {
          if (checkCandidate(key, trimmed)) {
            return { unsafe: true };
          }
          lineBreak = nextBreak;
          continue;
        }
        break;
      }
      i = Math.max(i, j - 1);
      continue;
    }
    if (clean[v] === '[') {
      const end = findBalancedEnd(clean, v, '[', ']');
      if (end === -1) {
        return { unsafe: true }; // flow sin cerrar: fail closed
      }
      for (const item of splitTopLevel(clean.slice(v + 1, end)).filter((raw) => raw.trim() !== '')) {
        if (checkCandidate(key, item)) {
          return { unsafe: true };
        }
      }
      i = end;
      continue;
    }
    if (clean[v] === '{') {
      // Un mapping como valor de una key de módulo no es válido; fail closed.
      return { unsafe: true };
    }
    // Escalar (quoted o unquoted) hasta fin de línea o delimitador flow.
    let end = v;
    if (clean[end] === '"' || clean[end] === "'") {
      end = skipQuotedText(clean, end) + 1;
    } else {
      while (end < clean.length) {
        const ch = clean[end];
        if (ch === '\n' || ch === ',' || ch === '}' || ch === ']') {
          break;
        }
        end += 1;
      }
    }
    if (checkCandidate(key, clean.slice(v, end))) {
      return { unsafe: true };
    }
    i = Math.max(i, end - 1);
  }
  return { unsafe: false };
}

/** Inspecciona un config (JSON/YAML/package.json) bajo la política cerrada. */
async function inspectConfigFile(ctx: AnalyzerContext, configRel: string): Promise<boolean> {
  if (configRel === 'package.json' || configRel.endsWith('/package.json')) {
    return inspectConfigObject(
      await readJsonField(join(ctx.headDir, configRel), 'eslintConfig'),
    );
  }
  let text: string;
  try {
    text = await readFile(join(ctx.headDir, configRel), 'utf8');
  } catch {
    return false;
  }
  try {
    return inspectConfigObject(JSON.parse(text) as unknown);
  } catch {
    // Config YAML/extensionless no-JSON: sin parser YAML en deps runtime,
    // inspección key-aware de extends/plugins/parser/processor.
    return inspectYamlConfig(text).unsafe;
  }
}

/**
 * Revisa el config raíz de datos y todos los configs de datos del árbol
 * (incluidos `package.json` anidados con `eslintConfig`).
 */
async function hasUnsafeConfigsInTree(ctx: AnalyzerContext, rootConfigRel: string): Promise<boolean> {
  const configs = new Set<string>(await findEslintDataConfigFiles(ctx.headDir));
  configs.add(rootConfigRel);
  for (const rel of configs) {
    if (await inspectConfigFile(ctx, rel)) {
      return true;
    }
  }
  return false;
}

/**
 * True si el worktree trae `node_modules/` en la raíz o algún archivo cambiado
 * está bajo `node_modules/` (cubre `node_modules` que no viene en el diff pero
 * sí en la rama). Tolerante a ENOENT; `lstat` detecta también symlinks.
 */
async function hasWorktreeNodeModules(ctx: AnalyzerContext): Promise<boolean> {
  try {
    await lstat(join(ctx.headDir, 'node_modules'));
    return true;
  } catch {
    // Ausente en la raíz del head; revisar paths cambiados.
  }
  return ctx.changedFiles.some((file) => {
    const normalized = file.path.replace(/\\/g, '/');
    return (
      normalized === 'node_modules' ||
      normalized.startsWith('node_modules/') ||
      normalized.includes('/node_modules/')
    );
  });
}

/** Crea el adapter `eslint`. */
export function createEslintAdapter(): AnalyzerAdapter {
  const adapter: AnalyzerAdapter = {
    id: ESLINT_ID,

    configured: detectConfig,

    async version(ctx: AnalyzerContext): Promise<string | null> {
      if (!ctx.runChecks) {
        return null;
      }
      const result = await runEslint(ctx, ['--version']);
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
          reason: 'no eslint config',
        };
      }
      const configRel = await detectDataConfig(ctx);
      if (await hasExecutableConfig(ctx)) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'executable eslint config is not allowed',
        };
      }
      if (configRel !== null && (await hasUnsafeConfigsInTree(ctx, configRel))) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'unsafe eslint config content',
        };
      }
      if (await hasWorktreeNodeModules(ctx)) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'node_modules in worktree',
        };
      }
      const result = await runEslint(ctx, ['--version']);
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
        reason: result.reason ?? 'eslint is not executable',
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
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: 'no eslint config' }),
          diagnostics: [],
        };
      }
      const dataConfigRel = await detectDataConfig(ctx);
      if (await hasExecutableConfig(ctx)) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, {
            reason: 'executable eslint config is not allowed',
          }),
          diagnostics: [],
        };
      }
      if (dataConfigRel !== null && (await hasUnsafeConfigsInTree(ctx, dataConfigRel))) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, {
            reason: 'unsafe eslint config content',
          }),
          diagnostics: [],
        };
      }
      if (await hasWorktreeNodeModules(ctx)) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, {
            reason: 'node_modules in worktree',
          }),
          diagnostics: [],
        };
      }

      const applicableFiles = ctx.changedFiles
        .filter(
          (file) =>
            file.status !== ChangedFileStatus.Deleted && !file.binary && hasEslintExtension(file.path),
        )
        .map((file) => file.path);
      if (applicableFiles.length === 0) {
        return {
          coverage: adapter.coverage(CoverageStatus.Ran, { reason: 'no changed files' }),
          diagnostics: [],
        };
      }

      const configRel = await detectDataConfig(ctx);
      const version = ctx.preflightVersion !== undefined ? ctx.preflightVersion : await adapter.version(ctx);
      const configArgs =
        configRel !== null && configRel !== 'package.json'
          ? ['--no-eslintrc', '--config', configRel]
          : [];
      const result = await runEslint(ctx, [...configArgs, '--format', 'json', ...applicableFiles]);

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
      const parsedOutput = parseEslintOutput(result.stdout, ctx.headDir, exitCode);
      if (parsedOutput === null) {
        return {
          coverage: adapter.coverage(CoverageStatus.ParseFailed, {
            version,
            reason: 'eslint output is not valid JSON',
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
        tool: ESLINT_ID,
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      };
    },
  };

  async function runEslint(ctx: AnalyzerContext, args: string[]): Promise<AnalyzerCommandResult> {
    const runner: AnalyzerCommandRunner = ctx.runner ?? defaultAnalyzerRunner;
    return runner('eslint', args, {
      cwd: ctx.headDir,
      timeoutMs: ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
  }

  return adapter;
}
