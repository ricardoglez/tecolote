/**
 * Adaptadores de analizadores (F4) — punto de entrada público.
 *
 * Re-exporta la interfaz común, la ejecución segura, los adapters `tsc` /
 * `ast-grep` / policy-check y el registry. Los consumidores (p. ej. `pack.ts`)
 * importan desde aquí en vez de cada archivo interno.
 */

export { defaultAnalyzerRunner, sanitizeAnalyzerEnv, truncateOutput } from './exec.js';
export {
  compareByTool,
  compareStrings,
  computeFingerprint,
  dependenciesMissing,
  fileExists,
  findEslintDataConfigFiles,
  findExecutableEslintConfig,
  filterToChangedLines,
  firstChangedNewLine,
  lineInRanges,
  normalizeDiagnosticPath,
  normalizeSlashes,
  readJsonField,
  sortAndDedupeDiagnostics,
} from './normalize.js';
export { createPolicyCheckAdapter, parsePolicyCommand } from './policy-check.js';
export { createTscAdapter, TSC_ID } from './tsc.js';
export { createAstGrepAdapter, AST_GREP_ID } from './ast-grep.js';
export { createKnipAdapter, KNIP_ID } from './knip.js';
export { createDependencyCruiserAdapter, DEPENDENCY_CRUISER_ID } from './dependency-cruiser.js';
export { createEslintAdapter, ESLINT_ID } from './eslint.js';
export { detectAnalyzers, runAnalyzers } from './registry.js';
export type {
  AnalyzerAdapter,
  AnalyzerAvailability,
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerCommandStatus,
  AnalyzerContext,
  AnalyzerCoverageOptions,
  AnalyzerRunResult,
} from './types.js';
