import {
  ReviewSchemaVersion,
  ReviewSeverity,
  ReviewSealAsset,
  VerdictValue,
  type AnyValidatedReview,
  type EvidenceValidation,
  type Finding,
  type FindingV2,
  type InlineComment,
  type RenderResult,
  type RenderReviewOptions,
  type Review,
  type ReviewSeal,
} from '../types/review.types.js';
import { lineInRanges } from './analyzers/normalize.js';
import { PACKAGE_VERSION } from '../version.js';

/**
 * Renderer determinista: produce siempre las mismas secciones en el mismo
 * orden y el mismo cuerpo Markdown para el mismo Review validado. Sin
 * timestamps ni orden no determinista. Los inline comments se emiten sólo para
 * blockers/important en orden canónico.
 */

/** Orden canónico: `(path, start_line, rule_id ?? '', id)` por código UTF-16. */
function compareFindings(a: Finding, b: Finding): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.start_line !== b.start_line) return a.start_line < b.start_line ? -1 : 1;
  const aRule = a.rule_id ?? '';
  const bRule = b.rule_id ?? '';
  if (aRule !== bRule) return aRule < bRule ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function countSeverities(findings: Finding[]): {
  blocker: number;
  important: number;
  nit: number;
} {
  let blocker = 0;
  let important = 0;
  let nit = 0;
  for (const finding of findings) {
    if (finding.severity === ReviewSeverity.Blocker) blocker += 1;
    else if (finding.severity === ReviewSeverity.Important) important += 1;
    else if (finding.severity === ReviewSeverity.Nit) nit += 1;
  }
  return { blocker, important, nit };
}

function defaultSummary(review: AnyValidatedReview | Review, findings: Finding[]): string {
  const counts = countSeverities(findings);
  const verdict = review.verdict;
  return `Veredicto: ${verdict.value} (${verdict.event}). ${counts.blocker} blocker, ${counts.important} important, ${counts.nit} nit.`;
}

function defaultVerification(findings: Finding[]): string {
  const totalEvidence = findings.reduce((n, f) => n + f.evidence.length, 0);
  return `${findings.length} hallazgos, ${totalEvidence} evidencias.`;
}

function formatFinding(finding: Finding): string {
  const lines: string[] = [];
  lines.push(`- **${finding.severity}** \`${finding.id}\` — \`${finding.path}:${finding.start_line}\``);
  lines.push(`  ${finding.summary}`);
  if (finding.evidence.length > 0) {
    lines.push('  Evidencia:');
    for (const evidence of finding.evidence) {
      lines.push(`    - \`${evidence.path}:${evidence.line}\` — ${evidence.quote}`);
    }
  }
  if (finding.impact) {
    lines.push(`  Impacto: ${finding.impact}`);
  }
  if (finding.fix) {
    lines.push(`  Fix: ${finding.fix}`);
  }
  return lines.join('\n');
}

function inlineBody(finding: Finding): string {
  const lines: string[] = [];
  lines.push(`**${finding.severity}** \`${finding.id}\`: ${finding.summary}`);
  for (const evidence of finding.evidence) {
    lines.push(`- \`${evidence.path}:${evidence.line}\` — ${evidence.quote}`);
  }
  if (finding.impact) {
    lines.push(`Impacto: ${finding.impact}`);
  }
  if (finding.fix) {
    lines.push(`Fix: ${finding.fix}`);
  }
  return lines.join('\n');
}

function renderSection(title: string, content: string): string {
  return `## ${title}\n${content}`;
}

/** URL por defecto de los sellos: assets del tag de release (`v<versión>`) en el repo canónico. */
const DEFAULT_SEAL_BASE_URL = `https://raw.githubusercontent.com/ricardoglez/tecolote/v${PACKAGE_VERSION}/assets`;

/**
 * Base URL de los sellos SVG. Acepta un override explícito (opción
 * `sealBaseUrl` o `TECOLOTE_SEAL_BASE_URL` resuelto por el publicador) para
 * que una instancia self-hosted o un fork sirvan los assets desde su propia
 * copia; se normalizan las barras finales. Función pura: no lee el entorno.
 */
export function resolveSealBaseUrl(override?: string): string {
  const value = override?.trim();
  if (!value) {
    return DEFAULT_SEAL_BASE_URL;
  }
  return value.replace(/\/+$/, '');
}

/** Sello por veredicto: verde = sin hallazgos, azul = con notas, rojo = requiere cambios. */
const REVIEW_SEALS: Record<VerdictValue, ReviewSeal> = {
  [VerdictValue.LooksGood]: {
    asset: ReviewSealAsset.LooksGood,
    alt: 'tecolote review: looks_good — sin hallazgos',
  },
  [VerdictValue.LooksGoodWithNotes]: {
    asset: ReviewSealAsset.LooksGoodWithNotes,
    alt: 'tecolote review: looks_good_with_notes — con notas',
  },
  [VerdictValue.ChangesRequired]: {
    asset: ReviewSealAsset.ChangesRequired,
    alt: 'tecolote review: changes_required — requiere cambios',
  },
};

function renderSeal(review: AnyValidatedReview | Review, options: RenderReviewOptions = {}): string {
  const seal = REVIEW_SEALS[review.verdict.value];
  if (!seal) {
    throw new Error(`invalid verdict value for review seal: ${String(review.verdict.value)}`);
  }
  const alt = `${seal.alt} — commit ${review.head_sha}`;
  return `![${alt}](${resolveSealBaseUrl(options.sealBaseUrl)}/${seal.asset})`;
}

function formatNoRevisado(review: AnyValidatedReview | Review): string {
  const items = review.no_revisado ?? [];
  if (items.length === 0) {
    return 'Sin elementos sin revisar.';
  }
  return items.map((item) => `- ${item}`).join('\n');
}

/**
 * Lado del diff de un finding v2 para anclar el inline/filtro: el `side` de la
 * primera evidencia del finding que ancla su path y cubre su rango principal
 * `start_line..end_line`; si `validations` viene (validaciones del reporte), la
 * evidencia ancla debe estar marcada válida (una evidencia inválida no decide
 * el lado). Default `'new'` si no hay evidencia anclada.
 */
export function inlineSideForFinding(
  finding: FindingV2,
  validations?: EvidenceValidation[],
): 'new' | 'old' {
  const start = finding.start_line;
  const end = finding.end_line ?? finding.start_line;
  for (let index = 0; index < finding.evidence.length; index += 1) {
    const evidence = finding.evidence[index];
    if (
      evidence.path === finding.path &&
      evidence.line <= start &&
      (evidence.end_line ?? evidence.line) >= end
    ) {
      if (
        validations !== undefined &&
        !validations.some(
          (v) => v.finding_id === finding.id && v.index === index && v.valid,
        )
      ) {
        continue;
      }
      return evidence.side;
    }
  }
  return 'new';
}

/**
 * Agrupa los findings elegibles de un `Review` v2 por `(path, side, start_line)`
 * en un solo inline con los cuerpos en orden canónico (el de `findings` ya
 * ordenado por `compareFindings`); `side: 'old'` no colisiona con `new`.
 */
function groupInlineCommentsV2(
  findings: FindingV2[],
  validations?: EvidenceValidation[],
): InlineComment[] {
  const groups = new Map<string, InlineComment>();
  for (const finding of findings) {
    const side = inlineSideForFinding(finding, validations);
    const key = `${finding.path}\u0000${side}\u0000${finding.start_line}`;
    const body = inlineBody(finding);
    const existing = groups.get(key);
    if (existing !== undefined) {
      existing.body = `${existing.body}\n\n${body}`;
    } else {
      groups.set(key, { path: finding.path, line: finding.start_line, side, body });
    }
  }
  return [...groups.values()];
}

/**
 * Renderiza el cuerpo Markdown y los inline comments desde el Review validado.
 * Determinista: mismo input ⇒ bytes idénticos. No recibe el pack: los
 * requirements son evidencia del revisor, no se renderizan.
 */
export function renderReview(
  review: AnyValidatedReview | Review,
  options: RenderReviewOptions = {},
): RenderResult {
  const findings = [...review.findings].sort(compareFindings);
  const changedFiles = options.changedFiles;
  const isV2 = review.schema_version === ReviewSchemaVersion.V2;

  const sections: string[] = [];

  sections.push(renderSection('Resumen', review.summary ?? defaultSummary(review, findings)));
  sections.push(
    renderSection('Verificación', review.verification ?? defaultVerification(findings)),
  );

  sections.push(
    renderSection(
      'Hallazgos',
      findings.length === 0 ? 'Sin hallazgos.' : findings.map(formatFinding).join('\n'),
    ),
  );
  sections.push(
    renderSection(
      'Arquitectura / system design',
      review.architecture ?? 'Sin observaciones de arquitectura.',
    ),
  );
  sections.push(renderSection('No revisado', formatNoRevisado(review)));

  const body = `${sections.join('\n\n')}\n\n---\n\n${renderSeal(review, options)}\n`;

  const eligible = findings
    .filter(
      (finding) =>
        finding.severity === ReviewSeverity.Blocker ||
        finding.severity === ReviewSeverity.Important,
    )
    .filter((finding) => {
      // Regla (5) v2: un blocker/important fuera del diff no genera inline
      // (sigue en el cuerpo Markdown). Sin `changedFiles` no se filtra.
      if (!isV2 || changedFiles === undefined) {
        return true;
      }
      const file = changedFiles.find((candidate) => candidate.path === finding.path);
      if (file === undefined) {
        return false;
      }
      const side = inlineSideForFinding(finding as FindingV2, options.evidenceValidations);
      return lineInRanges(finding.start_line, file.changed_line_ranges[side]);
    });

  // v1: un inline por finding, byte-idéntico al render previo (sin `side`).
  // v2: agrupado por `(path, side, start_line)` con los cuerpos en orden canónico.
  const inline_comments: InlineComment[] = isV2
    ? groupInlineCommentsV2(eligible as FindingV2[], options.evidenceValidations)
    : eligible.map((finding) => ({
        path: finding.path,
        line: finding.start_line,
        body: inlineBody(finding),
      }));

  return { body, inline_comments };
}
