import { ValidationError } from '../errors.js';
import {
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type Finding,
  type ReviewVerdict,
} from '../types/review.types.js';

/** Versión de la tabla de coerción de la gate (entra en la clave de idempotencia). */
export const GATE_VERSION = 1;

/**
 * Gate pura verdict→event. Traduce los findings ya validados/normalizados al
 * veredicto y evento deterministas que se publican. Nunca muta el input y
 * NUNCA devuelve `approve`: el techo de publicación es `request_changes`.
 *
 * Tabla de coerción:
 *   - ≥1 blocker y autor != publisher ⇒ changes_required + request_changes;
 *   - ≥1 blocker y autor == publisher ⇒ changes_required + comment;
 *   - sin blockers y ≥1 important       ⇒ looks_good_with_notes + comment;
 *   - sólo nit o vacío                  ⇒ looks_good + comment.
 */
export function computeVerdict(
  findings: Pick<Finding, 'severity'>[],
  author: string,
  publisher: string,
): ReviewVerdict {
  let blockers = 0;
  let important = 0;

  for (const finding of findings) {
    switch (finding.severity) {
      case ReviewSeverity.Blocker:
        blockers += 1;
        break;
      case ReviewSeverity.Important:
        important += 1;
        break;
      case ReviewSeverity.Nit:
        break;
      default:
        throw new ValidationError(
          `invalid severity: ${String((finding as { severity?: unknown }).severity)}`,
        );
    }
  }

  if (blockers > 0) {
    const event =
      author === publisher ? VerdictEvent.Comment : VerdictEvent.RequestChanges;
    return {
      value: VerdictValue.ChangesRequired,
      event,
      reasons: [`blocker: ${blockers}`],
    };
  }

  if (important > 0) {
    return {
      value: VerdictValue.LooksGoodWithNotes,
      event: VerdictEvent.Comment,
      reasons: [`important: ${important}`],
    };
  }

  return { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] };
}
