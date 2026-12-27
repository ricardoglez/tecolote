/**
 * Adapter `ast-grep` (F4): ejecuta `sg scan --config <sgconfig> --json=stream`
 * sobre los archivos cambiados (no borrados ni binarios), parsea el JSON
 * stream y normaliza los matches filtrando a líneas cambiadas.
 */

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
  normalizeDiagnosticPath,
} from './normalize.js';
import type {
  AnalyzerAdapter,
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerContext,
} from './types.js';

export const AST_GREP_ID = 'ast-grep';
const DEFAULT_TIMEOUT_MS = 60_000;

/** Config detectada en orden de preferencia (yml antes que yaml). */
const CONFIG_PATHS = ['.tecolote/rules/sgconfig.yml', '.tecolote/rules/sgconfig.yaml'];

/** Forma esperada de un match de `sg scan --json=stream`. */
interface SgMatch {
  ruleId?: unknown;
  severity?: unknown;
  message?: unknown;
  file?: unknown;
  range?: {
    start?: { line?: unknown; column?: unknown };
    end?: { line?: unknown; column?: unknown };
  };
}

/** Mapea la severidad de ast-grep a un valor cerrado; desconocida ⇒ warning. */
function mapSeverity(value: unknown): DiagnosticSeverity {
  if (value === 'error') {
    return DiagnosticSeverity.Error;
  }
  if (value === 'warning' || value === 'warn') {
    return DiagnosticSeverity.Warning;
  }
  if (value === 'info') {
    return DiagnosticSeverity.Info;
  }
  return DiagnosticSeverity.Warning;
}

/** Normaliza un match JSON a `Diagnostic`, o `null` si es inválido/incompleto. */
function normalizeMatch(value: unknown, headDir: string, exitCode: number): Diagnostic | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const m = value as SgMatch;
  if (typeof m.ruleId !== 'string' || m.ruleId === '') {
    return null;
  }
  // ast-grep emite líneas 0-based en `--json=stream`; los diagnósticos del pack
  // son 1-based, así que sumamos 1. `rawLine` debe ser entero >= 0.
  const rawLine = m.range?.start?.line;
  if (typeof rawLine !== 'number' || !Number.isInteger(rawLine) || rawLine < 0) {
    return null;
  }
  if (typeof m.file !== 'string' || m.file === '') {
    return null;
  }

  const ruleId = m.ruleId;
  const path = normalizeDiagnosticPath(m.file, headDir);
  const startLine = rawLine + 1;
  const severity = mapSeverity(m.severity);
  const message = typeof m.message === 'string' && m.message !== '' ? m.message : ruleId;

  const rawEnd = m.range?.end?.line;
  const endLine =
    typeof rawEnd === 'number' && Number.isInteger(rawEnd) && rawEnd >= 0
      ? rawEnd + 1
      : undefined;
  const endLineIncluded = endLine !== undefined && endLine > startLine ? endLine : undefined;

  return {
    tool: AST_GREP_ID,
    rule_id: ruleId,
    path,
    line: startLine,
    ...(endLineIncluded !== undefined && { end_line: endLineIncluded }),
    severity,
    message,
    fingerprint: computeFingerprint({
      tool: AST_GREP_ID,
      path,
      rule_id: ruleId,
      line: startLine,
      end_line: endLineIncluded,
      severity,
      message,
    }),
    exit_code: exitCode,
  };
}

/**
 * Parsea el JSON stream (una línea por match; tolera BOM/CRLF). Una línea no
 * vacía que no parsee (salida truncada/malformada) invalida toda la salida y
 * devuelve `null`: eso es `parse_failed`, nunca `ran` con cero diagnósticos.
 */
function parseSgOutput(stdout: string, headDir: string, exitCode: number): Diagnostic[] | null {
  const diagnostics: Diagnostic[] = [];
  const text = stdout.replace(/^\uFEFF/, '');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      return null;
    }
    const match = normalizeMatch(parsed, headDir, exitCode);
    if (match) {
      diagnostics.push(match);
    }
  }
  return diagnostics;
}

/** Crea el adapter `ast-grep`. Detección por `.tecolote/rules/sgconfig.y(a)ml`. */
export function createAstGrepAdapter(): AnalyzerAdapter {
  const adapter: AnalyzerAdapter = {
    id: AST_GREP_ID,

    async configured(ctx: AnalyzerContext): Promise<boolean> {
      return (await detectConfig(ctx)) !== null;
    },

    async version(ctx: AnalyzerContext): Promise<string | null> {
      if (!ctx.runChecks) {
        return null;
      }
      const result = await runSg(ctx, ['--version']);
      if (result.status !== 'ran') {
        return null;
      }
      return result.stdout.trim() || null;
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
      const result = await runSg(ctx, ['--version']);
      if (result.status === 'ran') {
        return { available: true, version: result.stdout.trim() || null };
      }
      return {
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: result.reason ?? 'sg is not executable',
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
          coverage: adapter.coverage(CoverageStatus.Unavailable, { reason: 'sg config not found' }),
          diagnostics: [],
        };
      }

      const files = ctx.changedFiles
        .filter((f) => f.status !== ChangedFileStatus.Deleted && !f.binary)
        .map((f) => f.path);
      if (files.length === 0) {
        return {
          coverage: adapter.coverage(CoverageStatus.Ran, { reason: 'no changed files' }),
          diagnostics: [],
        };
      }

      const version = ctx.preflightVersion !== undefined ? ctx.preflightVersion : await adapter.version(ctx);
      const result = await runSg(ctx, ['scan', '--config', configRel, '--json=stream', ...files]);
      if (result.status === 'unavailable') {
        return {
          coverage: adapter.coverage(CoverageStatus.Unavailable, {
            version,
            reason: result.reason,
          }),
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
      const parsedOutput = parseSgOutput(result.stdout, ctx.headDir, exitCode);
      if (parsedOutput === null) {
        return {
          coverage: adapter.coverage(CoverageStatus.ParseFailed, {
            version,
            reason: 'ast-grep output is not a valid JSON lines stream',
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
        tool: AST_GREP_ID,
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      };
    },
  };

  async function detectConfig(ctx: AnalyzerContext): Promise<string | null> {
    for (const rel of CONFIG_PATHS) {
      if (await fileExists(join(ctx.headDir, rel))) {
        return rel;
      }
    }
    return null;
  }

  async function runSg(ctx: AnalyzerContext, args: string[]): Promise<AnalyzerCommandResult> {
    const runner: AnalyzerCommandRunner = ctx.runner ?? defaultAnalyzerRunner;
    return runner('sg', args, { cwd: ctx.headDir, timeoutMs: ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  }

  return adapter;
}
