/**
 * Adapter opcional `dependency-cruiser` (F4): detecta config
 * (`.dependency-cruiser.*` / `dependency-cruiser.*` / `.config/...`), ejecuta
 * `depcruise --output-type json --config <config> .` en el worktree y normaliza
 * las violaciones de `summary.violations` filtrando a líneas cambiadas.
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
} from './normalize.js';
import type {
  AnalyzerAdapter,
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from './types.js';

export const DEPENDENCY_CRUISER_ID = 'dependency-cruiser';
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Config de dependency-cruiser detectada en la raíz (orden de preferencia).
 *
 * Contrato de seguridad: sólo configs de datos (JSON/YAML). Los configs
 * `.js/.cjs/.mjs` son código ejecutable del PR y quedan EXCLUIDOS: un repo que
 * sólo los tenga se reporta `skipped` `no dependency-cruiser config`.
 */
const CONFIG_PATHS = [
  '.dependency-cruiser.json',
  '.dependency-cruiser.yml',
  '.dependency-cruiser.yaml',
  'dependency-cruiser.json',
  '.config/dependency-cruiser.json',
  '.config/dependency-cruiser.yml',
  '.config/dependency-cruiser.yaml',
];

/** Forma flexible de una violación de `summary.violations`. */
interface Violation {
  from?: unknown;
  to?: unknown;
  rule?: unknown;
  ruleName?: unknown;
  severity?: unknown;
  comment?: unknown;
  line?: unknown;
}

function mapSeverity(value: unknown): DiagnosticSeverity {
  if (value === 'error') {
    return DiagnosticSeverity.Error;
  }
  if (value === 'warn' || value === 'warning') {
    return DiagnosticSeverity.Warning;
  }
  if (value === 'info') {
    return DiagnosticSeverity.Info;
  }
  return DiagnosticSeverity.Warning;
}

function extractRuleName(rule: unknown): string | null {
  if (typeof rule === 'string' && rule !== '') {
    return rule;
  }
  if (typeof rule === 'object' && rule !== null) {
    const name = (rule as { name?: unknown }).name;
    if (typeof name === 'string' && name !== '') {
      return name;
    }
  }
  return null;
}

function extractRuleSeverity(rule: unknown): string | null {
  if (typeof rule === 'object' && rule !== null) {
    const severity = (rule as { severity?: unknown }).severity;
    if (typeof severity === 'string' && severity !== '') {
      return severity;
    }
  }
  return null;
}

/**
 * Intenta resolver la línea de una violación sin `line` explícito desde
 * `modules[].dependencies[]` (matching `from`→`source` y `to`→`resolved`).
 * Devuelve `null` si no encuentra un `line` entero positivo.
 */
function resolveDependencyLine(modules: unknown, from: string | null, to: string | null): number | null {
  if (!Array.isArray(modules) || from === null || to === null) {
    return null;
  }
  for (const mod of modules) {
    if (typeof mod !== 'object' || mod === null) {
      continue;
    }
    const source = (mod as { source?: unknown }).source;
    if (source !== from) {
      continue;
    }
    const dependencies = (mod as { dependencies?: unknown }).dependencies;
    if (!Array.isArray(dependencies)) {
      continue;
    }
    for (const dep of dependencies) {
      if (typeof dep !== 'object' || dep === null) {
        continue;
      }
      const typedDep = dep as { resolved?: unknown; module?: unknown; line?: unknown };
      if (typedDep.resolved !== to && typedDep.module !== to) {
        continue;
      }
      const line = typedDep.line;
      if (typeof line === 'number' && Number.isInteger(line) && line >= 1) {
        return line;
      }
    }
  }
  return null;
}

/** Normaliza una violación a `Diagnostic`, o `null` si es inválida/incompleta. */
function normalizeViolation(
  value: unknown,
  headDir: string,
  exitCode: number,
  changedFiles: ChangedFile[],
  modules: unknown,
): Diagnostic | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const violation = value as Violation;

  const from = typeof violation.from === 'string' && violation.from !== '' ? violation.from : null;
  const to = typeof violation.to === 'string' && violation.to !== '' ? violation.to : null;
  const rawPath = from ?? to;
  if (rawPath === null) {
    return null;
  }
  const path = normalizeDiagnosticPath(rawPath, headDir);

  let ruleId = 'dependency-cruiser';
  const ruleName = extractRuleName(violation.rule);
  if (ruleName !== null) {
    ruleId = ruleName;
  } else if (typeof violation.ruleName === 'string' && violation.ruleName !== '') {
    ruleId = violation.ruleName;
  }

  // Línea: explícita si la trae la violación; si no, desde
  // `modules[].dependencies[]`; si no, ancla a la primera línea cambiada del
  // archivo (los hallazgos file-level no deben perderse por anclarse a línea 1).
  const explicitLine =
    typeof violation.line === 'number' && Number.isInteger(violation.line) && violation.line >= 1
      ? violation.line
      : null;
  const line =
    explicitLine ??
    resolveDependencyLine(modules, from, to) ??
    firstChangedNewLine(changedFiles, path) ??
    1;

  const ruleSeverity = extractRuleSeverity(violation.rule);
  const severity: DiagnosticSeverity =
    ruleSeverity !== null
      ? mapSeverity(ruleSeverity)
      : typeof violation.severity === 'string'
        ? mapSeverity(violation.severity)
        : DiagnosticSeverity.Warning;

  const comment =
    typeof violation.comment === 'string' && violation.comment !== '' ? violation.comment : null;
  const message = comment ?? `${from ?? to} -> ${to ?? ''}`;

  return {
    tool: DEPENDENCY_CRUISER_ID,
    rule_id: ruleId,
    path,
    line,
    severity,
    message,
    fingerprint: computeFingerprint({
      tool: DEPENDENCY_CRUISER_ID,
      path,
      rule_id: ruleId,
      line,
      severity,
      message,
    }),
    exit_code: exitCode,
  };
}

/**
 * Parsea `{ summary: { violations: [...] } }` a diagnósticos normalizados.
 * Devuelve `null` si la salida no es JSON o no trae `summary.violations`
 * (salida truncada/malformada ⇒ `parse_failed`).
 */
function parseDepcruiseOutput(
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
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const modules = (parsed as { modules?: unknown }).modules;
  const summary = (parsed as { summary?: unknown }).summary;
  if (typeof summary !== 'object' || summary === null) {
    return null;
  }
  const violations = (summary as { violations?: unknown }).violations;
  if (!Array.isArray(violations)) {
    return null;
  }

  for (const violation of violations) {
    const diagnostic = normalizeViolation(violation, headDir, exitCode, changedFiles, modules);
    if (diagnostic !== null) {
      diagnostics.push(diagnostic);
    }
  }
  return diagnostics;
}

/** Detección por filesystem (sin spawn): devuelve el path relativo del config. */
async function detectConfig(ctx: AnalyzerContext): Promise<string | null> {
  for (const rel of CONFIG_PATHS) {
    if (await fileExists(join(ctx.headDir, rel))) {
      return rel;
    }
  }
  return null;
}

/** Crea el adapter `dependency-cruiser`. */
export function createDependencyCruiserAdapter(): AnalyzerAdapter {
  const adapter: AnalyzerAdapter = {
    id: DEPENDENCY_CRUISER_ID,

    async configured(ctx: AnalyzerContext): Promise<boolean> {
      return (await detectConfig(ctx)) !== null;
    },

    async version(ctx: AnalyzerContext): Promise<string | null> {
      if (!ctx.runChecks) {
        return null;
      }
      const result = await runDepcruise(ctx, ['--version']);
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
      if ((await detectConfig(ctx)) === null) {
        return {
          available: false,
          status: CoverageStatus.Skipped,
          version: null,
          reason: 'no dependency-cruiser config',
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
      const result = await runDepcruise(ctx, ['--version']);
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
        reason: result.reason ?? 'depcruise is not executable',
      };
    },

    async run(ctx: AnalyzerContext) {
      if (!ctx.runChecks) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: 'run_checks disabled' }),
          diagnostics: [],
        };
      }
      const configRel = await detectConfig(ctx);
      if (configRel === null) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, {
            reason: 'no dependency-cruiser config',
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

      const version = ctx.preflightVersion !== undefined ? ctx.preflightVersion : await adapter.version(ctx);
      const result = await runDepcruise(ctx, [
        '--output-type',
        'json',
        '--config',
        configRel,
        '.',
      ]);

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
      const parsedOutput = parseDepcruiseOutput(result.stdout, ctx.headDir, exitCode, ctx.changedFiles);
      if (parsedOutput === null) {
        return {
          coverage: adapter.coverage(CoverageStatus.ParseFailed, {
            version,
            reason: 'dependency-cruiser output is not valid JSON',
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
        tool: DEPENDENCY_CRUISER_ID,
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      };
    },
  };

  async function runDepcruise(
    ctx: AnalyzerContext,
    args: string[],
  ): Promise<AnalyzerCommandResult> {
    const runner: AnalyzerCommandRunner = ctx.runner ?? defaultAnalyzerRunner;
    return runner('depcruise', args, {
      cwd: ctx.headDir,
      timeoutMs: ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
  }

  return adapter;
}
