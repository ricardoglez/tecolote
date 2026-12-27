import type { ValidationIssue } from '../types/review.types.js';

/** Etiqueta legible de un issue: `F-2.severity` o `pack_hash`. */
export function issueLabel(issue: ValidationIssue): string {
  if (issue.finding_id && issue.field) {
    const marker = `findings[${issue.finding_id}]`;
    if (issue.field === marker) {
      return issue.finding_id;
    }
    if (issue.field.startsWith(`${marker}.`)) {
      return `${issue.finding_id}.${issue.field.slice(marker.length + 1)}`;
    }
  }
  return issue.field;
}

/** Une todos los errores nombrando campo (+ finding id) y mensaje. */
export function formatValidationErrors(errors: ValidationIssue[]): string {
  return errors.map((issue) => `${issueLabel(issue)}: ${issue.message}`).join('; ');
}
