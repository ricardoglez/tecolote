/**
 * Proveedor opcional de símbolos (F5): adapter read-only sobre CodeGraph.
 *
 * - Se activa sólo con `symbols: codegraph` en `.tecolote.yaml` (default `none`).
 * - Si `.codegraph/` no existe en el worktree aislado (`headDir`), lo construye
 *   con `codegraph init` (timeout propio); si el binario falta, el init falla
 *   o el índice sigue sin existir, devuelve `symbols.status: unavailable` con
 *   la razón y el ReviewPack sigue siendo válido.
 * - Los resultados son heurísticos (tree-sitter/call graph sin type-checking):
 *   se etiquetan con `provider: "codegraph"` y `confidence` fija, y NUNCA deben
 *   usarse como gate determinista.
 * - Sin shell, env sanitizado y timeout por comando (reutiliza el runner de
 *   analizadores).
 */

import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ChangedFileStatus,
  SymbolsProvider,
  SymbolsStatus,
} from '../types/review.types.js';
import type {
  ChangedFile,
  LineRange,
  ReviewSymbols,
  SymbolLocation,
} from '../types/review.types.js';
import type { SymbolsSectionContext } from '../types/review.types.js';
export type { SymbolsSectionContext };
import { defaultAnalyzerRunner } from './analyzers/exec.js';
import type { AnalyzerCommandResult, AnalyzerCommandRunner } from './analyzers/types.js';

export const CODEGRAPH_PROVIDER = 'codegraph';
/** Confianza fija y documentada: grafo estructural heurístico, sin type-checking. */
export const CODEGRAPH_CONFIDENCE = 0.6;
/** Tope determinista de símbolos cambiados a enriquecer con callers/callees. */
export const CODEGRAPH_MAX_CHANGED_SYMBOLS = 20;
/** Tope determinista de entradas en `callers`/`callees`. */
export const CODEGRAPH_MAX_RELATIONS = 50;
/** Tope determinista de `impacted_tests`. */
export const CODEGRAPH_MAX_TESTS = 100;
const CODEGRAPH_TIMEOUT_MS = 30_000;
const CODEGRAPH_INIT_TIMEOUT_MS = 60_000;
/** Presupuesto total (ms) de la sección `symbols`: init + query + relations. */
export const CODEGRAPH_SYMBOLS_BUDGET_MS = 25_000;
const CODEGRAPH_MAX_OUTPUT_CHARS = 8 * 1024 * 1024;
const QUERY_LIMIT = 20_000;

type JsonResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: string };

function skippedSymbols(): ReviewSymbols {
  return {
    status: SymbolsStatus.Skipped,
    provider: SymbolsProvider.None,
    confidence: null,
    reason: null,
  };
}

function unavailableSymbols(reason: string): ReviewSymbols {
  return {
    status: SymbolsStatus.Unavailable,
    provider: CODEGRAPH_PROVIDER,
    confidence: null,
    reason,
  };
}

async function codegraphIndexExists(headDir: string): Promise<boolean> {
  try {
    return (await stat(join(headDir, '.codegraph'))).isDirectory();
  } catch {
    return false;
  }
}

async function runCodegraphJson(
  ctx: SymbolsSectionContext,
  runner: AnalyzerCommandRunner,
  args: string[],
  timeoutMs: number,
): Promise<JsonResult> {
  const result: AnalyzerCommandResult = await runner('codegraph', args, {
    cwd: ctx.headDir,
    timeoutMs,
    maxOutputChars: CODEGRAPH_MAX_OUTPUT_CHARS,
  });
  const subcommand = args[0] ?? 'codegraph';
  if (result.status === 'unavailable') {
    return { ok: false, reason: result.reason ?? `codegraph ${subcommand} unavailable` };
  }
  if (result.status === 'timed_out') {
    return { ok: false, reason: result.reason ?? `codegraph ${subcommand} timed out` };
  }
  if (result.exitCode !== 0) {
    return {
      ok: false,
      reason: `codegraph ${subcommand} exited with code ${result.exitCode ?? 'unknown'}`,
    };
  }
  try {
    return { ok: true, value: JSON.parse(result.stdout) as unknown };
  } catch {
    return { ok: false, reason: `codegraph ${subcommand} returned invalid JSON` };
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

function parseSymbolLocation(raw: unknown): SymbolLocation | null {
  const record = asRecord(raw);
  if (record === null) {
    return null;
  }
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  const filePath = typeof record.filePath === 'string' ? normalizePath(record.filePath) : '';
  const line =
    typeof record.startLine === 'number' &&
    Number.isInteger(record.startLine) &&
    record.startLine >= 1
      ? record.startLine
      : null;
  if (name === '' || filePath === '' || line === null) {
    return null;
  }
  const kind =
    typeof record.kind === 'string' && record.kind.trim() !== ''
      ? record.kind.trim()
      : 'unknown';
  return { name, kind, path: filePath, line };
}

function compareLocations(a: SymbolLocation, b: SymbolLocation): number {
  const fields: Array<[string | number, string | number]> = [
    [a.path, b.path],
    [a.line, b.line],
    [a.name, b.name],
    [a.kind, b.kind],
  ];
  for (const [left, right] of fields) {
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
  }
  return 0;
}

function canonicalLocations(list: SymbolLocation[], max: number): SymbolLocation[] {
  const seen = new Set<string>();
  const unique: SymbolLocation[] = [];
  for (const item of list) {
    const key = `${item.path}\u0000${item.line}\u0000${item.name}\u0000${item.kind}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  unique.sort(compareLocations);
  return unique.slice(0, max);
}

function canonicalStrings(values: string[], max: number): string[] {
  return [...new Set(values.filter((value) => value !== ''))].sort().slice(0, max);
}

function rangesOverlap(ranges: LineRange[], start: number, end: number): boolean {
  return ranges.some((range) => range.start <= end && range.end >= start);
}

interface QuerySymbol extends SymbolLocation {
  endLine: number;
}

function parseQuerySymbols(value: unknown): QuerySymbol[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const symbols: QuerySymbol[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const node = record !== null ? asRecord(record.node) : null;
    if (node === null) {
      continue;
    }
    const location = parseSymbolLocation(node);
    if (location === null) {
      continue;
    }
    const kind = location.kind;
    if (kind === 'file' || kind === 'import') {
      continue;
    }
    const endLine =
      typeof node.endLine === 'number' &&
      Number.isInteger(node.endLine) &&
      node.endLine >= location.line
        ? node.endLine
        : location.line;
    symbols.push({ ...location, endLine });
  }
  return symbols;
}

function parseRelationList(value: unknown, key: 'callers' | 'callees'): SymbolLocation[] {
  const record = asRecord(value);
  const rawList = Array.isArray(value)
    ? value
    : record !== null && Array.isArray(record[key])
      ? (record[key] as unknown[])
      : [];
  const locations: SymbolLocation[] = [];
  for (const raw of rawList) {
    const location = parseSymbolLocation(raw);
    if (location === null) {
      continue;
    }
    if (location.kind === 'file' || location.kind === 'import') {
      continue;
    }
    locations.push(location);
  }
  return locations;
}

function parseAffectedTests(value: unknown): string[] {
  const record = asRecord(value);
  if (record === null || !Array.isArray(record.affectedTests)) {
    return [];
  }
  return record.affectedTests
    .filter((item): item is string => typeof item === 'string')
    .map((item) => normalizePath(item));
}

function changedRangesForFiles(changedFiles: ChangedFile[]): Map<string, LineRange[]> {
  const map = new Map<string, LineRange[]>();
  for (const file of changedFiles) {
    if (file.status === ChangedFileStatus.Deleted || file.binary) {
      continue;
    }
    const ranges = file.changed_line_ranges.new;
    if (ranges.length === 0) {
      // Renombrados/cambios sin líneas nuevas: no hay nada que cruzar contra símbolos.
      continue;
    }
    map.set(normalizePath(file.path), ranges);
  }
  return map;
}

type EnsureIndexResult = { ok: true } | { ok: false; reason: string };

/**
 * Garantiza `.codegraph/` en el worktree aislado: si ya existe no hace nada; si
 * falta ejecuta `codegraph init` (sin shell, env sanitizado, timeout propio).
 * Nunca lanza: los fallos se devuelven como razón para `unavailable`.
 */
async function ensureCodegraphIndex(
  ctx: SymbolsSectionContext,
  runner: AnalyzerCommandRunner,
  timeoutMs: number,
): Promise<EnsureIndexResult> {
  if (await codegraphIndexExists(ctx.headDir)) {
    return { ok: true };
  }
  const init = await runner('codegraph', ['init'], {
    cwd: ctx.headDir,
    timeoutMs,
    maxOutputChars: CODEGRAPH_MAX_OUTPUT_CHARS,
  });
  if (init.status === 'unavailable') {
    return { ok: false, reason: init.reason ?? 'codegraph init unavailable' };
  }
  if (init.status === 'timed_out') {
    return { ok: false, reason: init.reason ?? 'codegraph init timed out' };
  }
  if (init.exitCode !== 0) {
    return {
      ok: false,
      reason: `codegraph init exited with code ${init.exitCode ?? 'unknown'}`,
    };
  }
  if (!(await codegraphIndexExists(ctx.headDir))) {
    return {
      ok: false,
      reason: 'codegraph init finished without creating .codegraph in isolated worktree',
    };
  }
  return { ok: true };
}

/**
 * Construye la sección `symbols` del ReviewPack según `policy.symbols`.
 * Nunca lanza: cualquier fallo del proveedor se traduce en `unavailable` con
 * razón y el pack sigue siendo válido. Toda la sección (init + query +
 * affected + callers/callees) queda acotada por un presupuesto total
 * (`CODEGRAPH_SYMBOLS_BUDGET_MS`): al agotarlo devuelve `unavailable`.
 */
export async function buildSymbolsSection(
  ctx: SymbolsSectionContext,
): Promise<ReviewSymbols> {
  if (ctx.policy.symbols !== SymbolsProvider.Codegraph) {
    return skippedSymbols();
  }
  const changedRanges = changedRangesForFiles(ctx.changedFiles);
  const changedPaths = [...changedRanges.keys()].sort();
  if (changedPaths.length === 0) {
    // Sin paths cambiables no hay nada que enriquecer: no se gasta init ni query.
    return {
      status: SymbolsStatus.Ok,
      provider: CODEGRAPH_PROVIDER,
      confidence: CODEGRAPH_CONFIDENCE,
      reason: null,
      changed_symbols: [],
      callers: [],
      callees: [],
      impacted_tests: [],
    };
  }
  const budgetMs = ctx.budgetMs ?? CODEGRAPH_SYMBOLS_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  const remainingMs = (): number => deadline - Date.now();
  const stepTimeout = (perCallMs: number): number =>
    Math.max(1, Math.min(perCallMs, remainingMs()));
  const perCallTimeout = ctx.timeoutMs ?? CODEGRAPH_TIMEOUT_MS;
  const initTimeout = ctx.timeoutMs ?? CODEGRAPH_INIT_TIMEOUT_MS;
  const exhausted = (): ReviewSymbols =>
    unavailableSymbols(`codegraph symbols budget exhausted (${budgetMs} ms)`);

  const runner = ctx.runner ?? defaultAnalyzerRunner;
  if (remainingMs() <= 0) {
    return exhausted();
  }
  const ensured = await ensureCodegraphIndex(ctx, runner, stepTimeout(initTimeout));
  if (!ensured.ok) {
    return unavailableSymbols(ensured.reason);
  }

  if (remainingMs() <= 0) {
    return exhausted();
  }
  const queryResult = await runCodegraphJson(
    ctx,
    runner,
    ['query', '', '-j', '-l', String(QUERY_LIMIT), '-p', ctx.headDir],
    stepTimeout(perCallTimeout),
  );
  if (!queryResult.ok) {
    return unavailableSymbols(queryResult.reason);
  }

  const symbolsChanged: SymbolLocation[] = [];
  for (const symbol of parseQuerySymbols(queryResult.value)) {
    const ranges = changedRanges.get(symbol.path);
    if (ranges === undefined || ranges.length === 0) {
      continue;
    }
    if (rangesOverlap(ranges, symbol.line, symbol.endLine)) {
      symbolsChanged.push({
        name: symbol.name,
        kind: symbol.kind,
        path: symbol.path,
        line: symbol.line,
      });
    }
  }
  const changedSymbols = canonicalLocations(symbolsChanged, CODEGRAPH_MAX_CHANGED_SYMBOLS);

  if (remainingMs() <= 0) {
    return exhausted();
  }
  const affectedResult = await runCodegraphJson(
    ctx,
    runner,
    ['affected', ...changedPaths.slice(0, 100), '-j', '-p', ctx.headDir],
    stepTimeout(perCallTimeout),
  );
  if (!affectedResult.ok) {
    return unavailableSymbols(affectedResult.reason);
  }
  const impactedTests = canonicalStrings(
    parseAffectedTests(affectedResult.value),
    CODEGRAPH_MAX_TESTS,
  );

  const callers: SymbolLocation[] = [];
  const callees: SymbolLocation[] = [];
  for (const symbol of changedSymbols) {
    if (remainingMs() <= 0) {
      return exhausted();
    }
    const callersResult = await runCodegraphJson(
      ctx,
      runner,
      ['callers', symbol.name, '-j', '-p', ctx.headDir],
      stepTimeout(perCallTimeout),
    );
    if (!callersResult.ok) {
      return unavailableSymbols(callersResult.reason);
    }
    callers.push(...parseRelationList(callersResult.value, 'callers'));

    if (remainingMs() <= 0) {
      return exhausted();
    }
    const calleesResult = await runCodegraphJson(
      ctx,
      runner,
      ['callees', symbol.name, '-j', '-p', ctx.headDir],
      stepTimeout(perCallTimeout),
    );
    if (!calleesResult.ok) {
      return unavailableSymbols(calleesResult.reason);
    }
    callees.push(...parseRelationList(calleesResult.value, 'callees'));
  }

  return {
    status: SymbolsStatus.Ok,
    provider: CODEGRAPH_PROVIDER,
    confidence: CODEGRAPH_CONFIDENCE,
    reason: null,
    changed_symbols: changedSymbols,
    callers: canonicalLocations(callers, CODEGRAPH_MAX_RELATIONS),
    callees: canonicalLocations(callees, CODEGRAPH_MAX_RELATIONS),
    impacted_tests: impactedTests,
  };
}
