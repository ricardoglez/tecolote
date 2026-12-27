import { computePackHash } from './canonical.js';
import { normalizeVolatileOutput } from './specs.js';
import type {
  CommandEvidence,
  EvidenceHashInput,
  SourceHashInput,
} from '../types/review.types.js';

/**
 * Hashes explícitos del pack v2 (change `version-review-evidence`, ARQ-6).
 *
 * `source_hash` = contenido declarativo del PR (qué se revisa); `evidence_hash`
 * = lo observado (CI, validación de specs, cobertura, diagnósticos, truncado).
 * `computePackHash` es el primitivo SHA-256 del JSON canónico y se reutiliza
 * aquí tal cual; `computePackHash` v1 (con su payload) queda congelado.
 */

/**
 * Evidencia normalizada sólo para el hash: tiempos relativos volátiles y orden
 * de líneas de `openspec list` (su default ordena por mtime). La evidencia
 * cruda del pack no se muta.
 */
export function normalizeCanonicalEvidence(evidence: CommandEvidence): CommandEvidence {
  return {
    ...evidence,
    stdout: normalizeVolatileOutput(evidence.stdout),
    stderr: normalizeVolatileOutput(evidence.stderr),
  };
}

export function normalizeCanonicalList(evidence: CommandEvidence): CommandEvidence {
  const normalized = normalizeCanonicalEvidence(evidence);
  const trailingNewline = normalized.stdout.endsWith('\n');
  const lines = normalized.stdout.split(/\r?\n/);
  if (trailingNewline) {
    lines.pop();
  }
  const header = lines[0]?.trim() === 'Changes:' ? lines.shift() : undefined;
  lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const ordered = header !== undefined ? [header, ...lines] : lines;
  return {
    ...normalized,
    stdout: `${ordered.join('\n')}${trailingNewline ? '\n' : ''}`,
  };
}

/**
 * `source_hash` = SHA-256 del JSON canónico de `{version: 2, repo, pr_number,
 * base_sha, head_sha, merge_base, changed_files, specs: {has_openspec,
 * requirements}, policy, limits: {max_files, max_diff_lines}}`. `changed_files`
 * y `policy` son los v2 (hashes de contenido por archivo y `source_sha256`);
 * `specs` incluye SÓLO lo declarativo (nada de `status`/`validation`/`list`);
 * `symbols` no entra.
 */
export function computeSourceHash(input: SourceHashInput): string {
  return computePackHash({ version: 2, ...input });
}

/**
 * `evidence_hash` = SHA-256 del JSON canónico de `{source_hash, ci,
 * specs: {status, validation, list?}, coverage, diagnostics,
 * limits: {truncated, omitted}}` (incluye `list` sólo si está definido; SIN
 * `symbols`). La evidencia de `specs` se normaliza igual que para el `pack_hash`
 * v1 (tiempos relativos volátiles y orden de líneas de `openspec list`).
 */
export function computeEvidenceHash(input: EvidenceHashInput): string {
  const { specs, ...rest } = input;
  const { list, ...specRest } = specs;
  return computePackHash({
    ...rest,
    specs: {
      ...specRest,
      validation: normalizeCanonicalEvidence(specs.validation),
      ...(list !== undefined && { list: normalizeCanonicalList(list) }),
    },
  });
}
