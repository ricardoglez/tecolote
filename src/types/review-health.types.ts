import type { CiState, CommandStatus, FindingOrigin, PolicyStatus } from './review.types.js';

/** Nivel agregado de salud de un ReviewPack. */
export enum PackHealthLevel {
  Ok = 'ok',
  Attention = 'attention',
  Blocking = 'blocking',
}

/** Ids fijos de los hechos de salud del pack (orden canónico en `computePackHealth`). */
export enum PackHealthFactId {
  CiFailure = 'ci.failure',
  CiPending = 'ci.pending',
  CiNoChecks = 'ci.no_checks',
  CiUnavailable = 'ci.unavailable',
  SpecsFailed = 'specs.failed',
  SpecsUnavailable = 'specs.unavailable',
  PolicyInvalid = 'policy.invalid',
  AnalyzersDegraded = 'analyzers.degraded',
  LimitsTruncated = 'limits.truncated',
}

/** Un hecho de salud exige acknowledgment del Review con este `origin`. */
export interface PackHealthFact {
  id: PackHealthFactId;
  level: PackHealthLevel.Attention | PackHealthLevel.Blocking;
  required_origin: FindingOrigin;
}

/** Salud derivada del pack: nivel agregado y hechos en orden fijo. */
export interface PackHealth {
  level: PackHealthLevel;
  facts: PackHealthFact[];
}

/** Campos del pack que mira la regla de salud (v1 y v2 los comparten). */
export interface PackHealthInput {
  ci: { state: CiState };
  specs: { status: CommandStatus; validation: { exit_code: number | null } };
  policy: { status: PolicyStatus };
  coverage: { analyzers: Array<{ status: string }> };
  limits: { truncated: boolean };
}
