/**
 * Adapter `tsc` (F4): ejecuta `tsc --noEmit --pretty false -p tsconfig.json`
 * en el worktree, parsea diagnósticos `file(line,col): error|warning TSxxxx`
 * y los normaliza filtrando a líneas cambiadas.
 */

import { join } from 'node:path';
import { CoverageStatus, DiagnosticSeverity } from '../../types/review.types.js';
import type { Diagnostic } from '../../types/review.types.js';
import { defaultAnalyzerRunner } from './exec.js';
import {
  computeFingerprint,
  dependenciesMissing,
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

export const TSC_ID = 'tsc';
const DEFAULT_TIMEOUT_MS = 60_000;

/** `file(line,col): error|warning TSxxxx: message` (pretty false ⇒ una línea). */
const TSC_DIAGNOSTIC_RE = /^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+TS(\d+):\s*(.*)$/;

/** Parsea el stdout de `tsc --noEmit --pretty false` a diagnósticos normalizados. */
function parseTscOutput(stdout: string, headDir: string, exitCode: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === '') {
      continue;
    }
    const match = TSC_DIAGNOSTIC_RE.exec(line);
    if (!match) {
      continue;
    }
    const [, file, lineNum, , rawSeverity, code, message] = match;
    const path = normalizeDiagnosticPath(file, headDir);
    const lineNumber = Number.parseInt(lineNum, 10);
    const ruleId = `TS${code}`;
    const normalizedMessage = message.trim();
    const severity: DiagnosticSeverity =
      rawSeverity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning;
    diagnostics.push({
      tool: TSC_ID,
      rule_id: ruleId,
      path,
      line: lineNumber,
      severity,
      message: normalizedMessage,
      fingerprint: computeFingerprint({
        tool: TSC_ID,
        path,
        rule_id: ruleId,
        line: lineNumber,
        severity,
        message: normalizedMessage,
      }),
      exit_code: exitCode,
    });
  }
  return diagnostics;
}

/** Crea el adapter `tsc`. Detección por `tsconfig.json` (filesystem, sin spawn). */
export function createTscAdapter(): AnalyzerAdapter {
  const adapter: AnalyzerAdapter = {
    id: TSC_ID,

    async configured(ctx: AnalyzerContext): Promise<boolean> {
      return fileExists(join(ctx.headDir, 'tsconfig.json'));
    },

    async version(ctx: AnalyzerContext): Promise<string | null> {
      if (!ctx.runChecks) {
        return null;
      }
      const result = await runTsc(ctx, ['--version']);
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
      if (await dependenciesMissing(ctx.headDir)) {
        return {
          available: false,
          status: CoverageStatus.Unavailable,
          version: null,
          reason: 'dependencies not installed in isolated worktree',
        };
      }
      const result = await runTsc(ctx, ['--version']);
      if (result.status === 'ran') {
        return { available: true, version: (result.stdout.split(/\r?\n/)[0] ?? '').trim() || null };
      }
      return {
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: result.reason ?? 'tsc is not executable',
      };
    },

    async run(ctx: AnalyzerContext) {
      if (!ctx.runChecks) {
        return {
          coverage: adapter.coverage(CoverageStatus.Skipped, { reason: 'run_checks disabled' }),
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
      const result = await runTsc(ctx, ['--noEmit', '--pretty', 'false', '-p', 'tsconfig.json']);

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
      const diagnostics = filterToChangedLines(
        parseTscOutput(result.stdout, ctx.headDir, exitCode),
        ctx.changedFiles,
      );
      return {
        coverage: adapter.coverage(CoverageStatus.Ran, { version, reason: 'changed_lines_only' }),
        diagnostics,
      };
    },

    coverage(status, options) {
      return {
        tool: TSC_ID,
        status,
        ...(options?.version !== null && options?.version !== undefined && {
          version: options.version,
        }),
        ...(options?.reason !== undefined && { reason: options.reason }),
      };
    },
  };

  async function runTsc(ctx: AnalyzerContext, args: string[]): Promise<AnalyzerCommandResult> {
    const runner: AnalyzerCommandRunner = ctx.runner ?? defaultAnalyzerRunner;
    return runner('tsc', args, { cwd: ctx.headDir, timeoutMs: ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  }

  return adapter;
}
