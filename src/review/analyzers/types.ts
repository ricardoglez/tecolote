/**
 * Interfaz común de adaptadores de analizadores (change `deterministic-review`, F4).
 *
 * Sólo tipos e interfaces, sin lógica de ejecución. Los tipos del pack
 * (`AnalyzerCoverage`, `ReviewCoverage`, `Diagnostic`, `ChangedFile`,
 * `ReviewPolicy`, `CoverageStatus`) viven en `src/types/review.types.ts`.
 */

import type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerCommandStatus,
  AnalyzerCoverage,
  ChangedFile,
  CoverageStatus,
  Diagnostic,
  ReviewPolicy,
} from '../../types/review.types.js';

/**
 * Los tipos de comando (`AnalyzerCommandStatus`, `AnalyzerCommandResult`,
 * `AnalyzerCommandRunner`) viven en `src/types/review.types.ts` (capa de tipos)
 * y se re-exportan aquí para los módulos de analizadores.
 */
export type {
  AnalyzerCommandResult,
  AnalyzerCommandRunner,
  AnalyzerCommandStatus,
};

/** Contexto de un adaptador: worktree aislado + diff + policy + flags de seguridad. */
export interface AnalyzerContext {
  headDir: string;
  changedFiles: ChangedFile[];
  policy: ReviewPolicy;
  /** Sin `run_checks: true` no se ejecuta ningún binario de analizador/check. */
  runChecks: boolean;
  timeoutMs?: number;
  /** Runner inyectable (default: ejecutor real `defaultAnalyzerRunner`). */
  runner?: AnalyzerCommandRunner;
  /**
   * Versión ya resuelta en el preflight `available()` del registry; evita un
   * segundo spawn de `--version` en `run()`. Si no viene, `run()` la consulta.
   */
  preflightVersion?: string | null;
}

/** Disponibilidad de un adaptador (sin ejecutar su check principal). */
export interface AnalyzerAvailability {
  available: boolean;
  status?: CoverageStatus.Skipped | CoverageStatus.Unavailable;
  version?: string | null;
  reason?: string;
}

/** Resultado de `run` de un adaptador: cobertura + diagnósticos normalizados. */
export interface AnalyzerRunResult {
  coverage: AnalyzerCoverage;
  diagnostics: Diagnostic[];
}

/** Opciones del helper `coverage()` de cada adaptador. */
export interface AnalyzerCoverageOptions {
  version?: string | null;
  reason?: string;
}

/**
 * Contrato de un adaptador de analizador. `id`, `version`, `available`, `run`
 * y `coverage` son obligatorios; `configured` es la detección por filesystem
 * (sin ejecutar binarios) que usa el registry para decidir qué adapters corren.
 */
export interface AnalyzerAdapter {
  readonly id: string;
  version(ctx: AnalyzerContext): Promise<string | null>;
  available(ctx: AnalyzerContext): Promise<AnalyzerAvailability>;
  run(ctx: AnalyzerContext): Promise<AnalyzerRunResult>;
  coverage(status: CoverageStatus, options?: AnalyzerCoverageOptions): AnalyzerCoverage;
  configured?(ctx: AnalyzerContext): Promise<boolean>;
}
