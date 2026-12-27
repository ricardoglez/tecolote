import {
  CiState,
  CommandStatus,
  CoverageStatus,
  FindingOrigin,
  PolicyStatus,
  ReviewSeverity,
  type Finding,
  type ValidationIssue,
} from '../types/review.types.js';
import {
  PackHealthFactId,
  PackHealthLevel,
  type PackHealth,
  type PackHealthFact,
  type PackHealthInput,
} from '../types/review-health.types.js';

/** Estados de cobertura que degradan la salud del pack. */
const DEGRADED_COVERAGE: ReadonlySet<string> = new Set<string>([
  CoverageStatus.TimedOut,
  CoverageStatus.Unavailable,
  CoverageStatus.ParseFailed,
]);

function ciFacts(ci: PackHealthInput['ci']): PackHealthFact[] {
  switch (ci.state) {
    case CiState.Failure:
    case CiState.Error:
      return [{ id: PackHealthFactId.CiFailure, level: PackHealthLevel.Blocking, required_origin: FindingOrigin.Ci }];
    case CiState.Pending:
      return [{ id: PackHealthFactId.CiPending, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Ci }];
    case CiState.NoChecks:
      return [{ id: PackHealthFactId.CiNoChecks, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Ci }];
    case CiState.Unavailable:
      return [{ id: PackHealthFactId.CiUnavailable, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Ci }];
    case CiState.Success:
      return [];
    default: {
      // Exhaustividad: un CiState nuevo obliga a decidir su señal aquí.
      const unreachable: never = ci.state;
      return unreachable;
    }
  }
}

function specsFacts(specs: PackHealthInput['specs']): PackHealthFact[] {
  if (specs.status === CommandStatus.Ran) {
    const exit = specs.validation.exit_code;
    // `exit_code: null` = el proceso murió por señal/timeout sin terminar de validar.
    if (exit === null) {
      return [{ id: PackHealthFactId.SpecsUnavailable, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Spec }];
    }
    return exit !== 0
      ? [{ id: PackHealthFactId.SpecsFailed, level: PackHealthLevel.Blocking, required_origin: FindingOrigin.Spec }]
      : [];
  }
  if (specs.status === CommandStatus.Unavailable) {
    return [{ id: PackHealthFactId.SpecsUnavailable, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Spec }];
  }
  return [];
}

/**
 * Deriva la salud del pack (pura, sin I/O ni reloj). Los hechos salen siempre
 * en el orden fijo de la tabla de señales; el nivel agregado es
 * `blocking` > `attention` > `ok`.
 */
export function computePackHealth(pack: PackHealthInput): PackHealth {
  const facts: PackHealthFact[] = [
    ...ciFacts(pack.ci),
    ...specsFacts(pack.specs),
    ...(pack.policy.status === PolicyStatus.Invalid
      ? [{ id: PackHealthFactId.PolicyInvalid, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Policy } as const]
      : []),
    ...(pack.coverage.analyzers.some((a) => DEGRADED_COVERAGE.has(a.status))
      ? [{ id: PackHealthFactId.AnalyzersDegraded, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Tool } as const]
      : []),
    ...(pack.limits.truncated
      ? [{ id: PackHealthFactId.LimitsTruncated, level: PackHealthLevel.Attention, required_origin: FindingOrigin.Agent } as const]
      : []),
  ];
  const level = facts.some((f) => f.level === PackHealthLevel.Blocking)
    ? PackHealthLevel.Blocking
    : facts.length > 0
      ? PackHealthLevel.Attention
      : PackHealthLevel.Ok;
  return { level, facts };
}

/** Prefijo de `policy.rules` que relaja (deja de exigir acknowledgment) un hecho `attention`. */
export const HEALTH_RELAX_PREFIX = 'health.relax:';

/** Findings del Review sufficient para la regla: severidad y origen. */
export type HealthAcknowledgingFinding = Pick<Finding, 'severity' | 'origin'>;

/**
 * Regla de acknowledgment (ARQ-4, D3/D4b/D5): cada hecho `attention|blocking`
 * del pack debe estar reconocido por un finding del Review.
 * - `attention`: cualquier finding con `origin === fact.required_origin`.
 * - `blocking`: un finding `blocker|important` de ese `origin`.
 * - `health.relax:<fact.id>` en `policy.rules` relaja sólo hechos `attention`.
 * Un hecho sin acknowledgment produce un error `health_unacknowledged:<fact.id>`.
 */
export function healthAcknowledgmentErrors(
  health: PackHealth,
  findings: readonly HealthAcknowledgingFinding[],
  policyRules: readonly string[] = [],
): ValidationIssue[] {
  const relaxed = new Set(
    policyRules
      .filter((rule) => rule.startsWith(HEALTH_RELAX_PREFIX))
      .map((rule) => rule.slice(HEALTH_RELAX_PREFIX.length)),
  );
  const errors: ValidationIssue[] = [];
  for (const fact of health.facts) {
    if (fact.level === PackHealthLevel.Attention && relaxed.has(fact.id)) {
      continue;
    }
    const blocking = fact.level === PackHealthLevel.Blocking;
    const acknowledged = findings.some(
      (f) =>
        f.origin === fact.required_origin &&
        (!blocking ||
          f.severity === ReviewSeverity.Blocker ||
          f.severity === ReviewSeverity.Important),
    );
    if (!acknowledged) {
      errors.push({
        field: `health.${fact.id}`,
        message: blocking
          ? `health_unacknowledged:${fact.id}: pack health requires a blocker or important finding with origin ${fact.required_origin}`
          : `health_unacknowledged:${fact.id}: pack health requires a finding with origin ${fact.required_origin} (or policy rule ${HEALTH_RELAX_PREFIX}${fact.id})`,
      });
    }
  }
  return errors;
}
