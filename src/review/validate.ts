import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import {
  FindingCategory,
  FindingOrigin,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type Diagnostic,
  type DowngradeRecord,
  type Evidence,
  type EvidenceV2,
  type EvidenceValidation,
  type Finding,
  type FindingV2,
  type Review,
  type ReviewV2,
  type ReviewValidationOptions,
  type ValidationIssue,
  type ValidationReport,
  type ValidatedReview,
  type ValidatedReviewV2,
} from '../types/review.types.js';
import { assertSafeEvidencePath } from './evidence.js';
import { readBlobAt, sha256Hex } from './content-hash.js';
import { computeVerdict } from './gate.js';
import { computePackHealth, healthAcknowledgmentErrors } from './pack-health.js';

/** Origenes tool-backed: su blocker exige `rule_id` y evidencia verificada. */
const TOOL_BACKED_ORIGINS = new Set<FindingOrigin>([
  FindingOrigin.Tool,
  FindingOrigin.Policy,
  FindingOrigin.Spec,
  FindingOrigin.Ci,
]);

const evidenceSchema = z.object({
  source: z.string().optional(),
  path: z.string().min(1),
  line: z.number().int().positive(),
  end_line: z.number().int().positive().optional(),
  quote: z.string(),
  content_sha256: z.string(),
});

const verdictSchema = z.object({
  value: z.nativeEnum(VerdictValue),
  event: z.nativeEnum(VerdictEvent),
  reasons: z.array(z.string()).optional(),
});

const findingSchema = z.object({
  id: z.string().min(1),
  severity: z.nativeEnum(ReviewSeverity),
  category: z.nativeEnum(FindingCategory),
  origin: z.nativeEnum(FindingOrigin),
  path: z.string().min(1),
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive().optional(),
  summary: z.string().min(1),
  evidence: z.array(evidenceSchema),
  rule_id: z.string().optional(),
  impact: z.string().optional(),
  fix: z.string().optional(),
});

/** Schema zod del Review JSON de entrada (enums y campos cerrados). */
export const reviewSchema = z.object({
  schema_version: z.literal(ReviewSchemaVersion.V1),
  head_sha: z.string().min(1),
  pack_hash: z.string().min(1),
  findings: z.array(findingSchema),
  verdict: verdictSchema,
  prompt_hash: z.string().optional(),
  model: z.string().optional(),
  summary: z.string().optional(),
  verification: z.string().optional(),
  architecture: z.string().optional(),
  no_revisado: z.array(z.string()).optional(),
});

/** Evidencia v2: exige el lado del diff (`new` u `old`). */
const evidenceV2Schema = evidenceSchema.extend({
  side: z.enum(['new', 'old']),
});

/** Finding v2: evidencia v2 y `diagnostic_fingerprint` opcional. */
const findingV2Schema = findingSchema.extend({
  diagnostic_fingerprint: z.string().min(1).optional(),
  evidence: z.array(evidenceV2Schema),
});

/**
 * Schema zod del Review v2 de entrada: sin `verdict` ni `pack_hash`; identifica
 * el pack por `source_hash`/`evidence_hash`. Los metadatos opcionales son los
 * mismos que v1.
 */
export const reviewSchemaV2 = z.object({
  schema_version: z.literal(ReviewSchemaVersion.V2),
  head_sha: z.string().min(1),
  source_hash: z.string().min(1),
  evidence_hash: z.string().min(1),
  findings: z.array(findingV2Schema),
  prompt_hash: z.string().optional(),
  model: z.string().optional(),
  summary: z.string().optional(),
  verification: z.string().optional(),
  architecture: z.string().optional(),
  no_revisado: z.array(z.string()).optional(),
});

/**
 * Convierte un issue de zod en un `ValidationIssue` con `field` legible y,
 * cuando aplica, el `finding_id` (p. ej. `findings[F-2].severity`).
 */
function describeIssue(
  issue: z.ZodIssue,
  input: unknown,
  nestedBrackets = false,
): ValidationIssue {
  const path = issue.path as (string | number)[];
  let field: string;
  let findingId: string | undefined;

  if (path[0] === 'findings' && typeof path[1] === 'number') {
    const idx = path[1] as number;
    const rest = path.slice(2);
    const rawFindings = (input as { findings?: unknown }).findings;
    const rawId =
      Array.isArray(rawFindings) && typeof (rawFindings[idx] as { id?: unknown })?.id === 'string'
        ? ((rawFindings[idx] as { id?: unknown }).id as string)
        : '';
    findingId = rawId !== '' ? rawId : String(idx);
    // v1 conserva su formato histórico (`evidence.0.line`); v2 usa `[0]`.
    const nested = nestedBrackets ? joinPathSegments(rest) : rest.map(String).join('.');
    field = rest.length > 0 ? `findings[${findingId}].${nested}` : `findings[${findingId}]`;
  } else {
    field = path.map(String).join('.');
  }

  const message = describeMessage(issue, field);
  return findingId ? { field, message, finding_id: findingId } : { field, message };
}

/** Une segmentos de path zod: índices numéricos como `[n]`, el resto con `.`. */
function joinPathSegments(segments: (string | number)[]): string {
  let out = '';
  for (const segment of segments) {
    if (typeof segment === 'number') {
      out += `[${segment}]`;
    } else if (out.length === 0) {
      out = segment;
    } else {
      out += `.${segment}`;
    }
  }
  return out;
}

/** Último segmento de un `field` punteado (p. ej. `severity`). */
function leaf(field: string): string {
  const parts = field.split('.');
  return parts[parts.length - 1];
}

/** Traduce el código/recibido de un issue zod a un mensaje legible y estable. */
function describeMessage(issue: z.ZodIssue, field: string): string {
  switch (issue.code) {
    case 'invalid_literal':
      return `unsupported ${field}: ${JSON.stringify(issue.received)}`;
    case 'invalid_enum_value':
      return `invalid ${leaf(field)} ${JSON.stringify(issue.received)}`;
    case 'too_small':
      if (issue.type === 'string') {
        return `${field} must not be empty`;
      }
      return issue.inclusive
        ? `invalid ${field}: must be >= ${issue.minimum}`
        : `invalid ${field}: must be > ${issue.minimum}`;
    case 'invalid_type':
      if (issue.received === 'undefined') {
        return `missing required field "${field}"`;
      }
      return `invalid type for "${field}" (expected ${issue.expected}, received ${issue.received})`;
    default:
      return `invalid ${field}: ${issue.message}`;
  }
}

/** Primer id duplicado entre los findings, o `null` si no hay duplicados. */
function findDuplicateId(findings: Finding[]): string | null {
  const seen = new Set<string>();
  for (const finding of findings) {
    if (seen.has(finding.id)) {
      return finding.id;
    }
    seen.add(finding.id);
  }
  return null;
}

/**
 * Resuelve `relPath` dentro de `headDir` sin escapar con `..` ni rutas
 * absolutas. Devuelve `null` si el path es inseguro.
 */
function resolveWithin(headDir: string, relPath: string): string | null {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) {
    return null;
  }
  if (isAbsolute(relPath)) {
    return null;
  }
  const full = resolve(headDir, relPath);
  const rel = relative(headDir, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return null;
  }
  return full;
}

/** Cuenta de líneas real: un salto de línea final no crea una línea fantasma. */
function countLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  const lines = content.split('\n');
  return content.endsWith('\n') ? lines.length - 1 : lines.length;
}

/** Contenido citado (línea o rango `line..end_line`, inclusivo, 1-based). */
function extractCitedLines(content: string, line: number, endLine?: number): string {
  const lines = content.split('\n');
  const start = line - 1;
  const end = (endLine ?? line) - 1;
  return lines.slice(start, end + 1).join('\n');
}

/** Colapsa espacios y saltos (y recorta) para comparar citas de forma estable. */
function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Normaliza un `content_sha256` (prefijo `sha256:`, mayúsculas/minúsculas). */
function normalizeHash(hash: string): string {
  const lower = hash.trim().toLowerCase();
  return lower.startsWith('sha256:') ? lower.slice('sha256:'.length) : lower;
}

/** Verifica una evidencia contra el head y devuelve su resultado. */
async function verifyEvidenceAgainstHead(
  headDir: string,
  finding: Finding,
  evidence: Evidence,
  index: number,
): Promise<EvidenceValidation> {
  const base = {
    finding_id: finding.id,
    index,
    path: evidence.path,
    line: evidence.line,
    end_line: evidence.end_line,
  };

  const fullPath = resolveWithin(headDir, evidence.path);
  if (fullPath === null) {
    return {
      ...base,
      valid: false,
      reason: `invalid-path: ${evidence.path} is not a safe relative path within the head`,
    };
  }

  let isFile = false;
  try {
    isFile = (await stat(fullPath)).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) {
    return {
      ...base,
      valid: false,
      reason: `missing-path: ${evidence.path} does not exist in the head`,
    };
  }

  // Resuelve symlinks y exige que el archivo real siga dentro de `headDir`.
  let realHead: string;
  let realFullPath: string;
  try {
    realHead = await realpath(headDir);
    realFullPath = await realpath(fullPath);
  } catch {
    return {
      ...base,
      valid: false,
      reason: `missing-path: ${evidence.path} does not exist in the head`,
    };
  }
  const realRel = relative(realHead, realFullPath);
  if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
    return {
      ...base,
      valid: false,
      reason: `invalid-path: ${evidence.path} escapes the head via symlink`,
    };
  }

  const buffer = await readFile(fullPath);
  const content = buffer.toString('utf8');
  const lineCount = countLines(content);

  if (evidence.line < 1 || evidence.line > lineCount) {
    return {
      ...base,
      valid: false,
      reason: `line-bounds: line ${evidence.line} is out of range (file has ${lineCount} lines)`,
    };
  }
  if (evidence.end_line !== undefined) {
    if (evidence.end_line < evidence.line || evidence.end_line > lineCount) {
      return {
        ...base,
        valid: false,
        reason: `line-bounds: range ${evidence.line}..${evidence.end_line} is out of range (file has ${lineCount} lines)`,
      };
    }
  }

  const cited = extractCitedLines(content, evidence.line, evidence.end_line);
  const normalizedQuote = normalizeText(evidence.quote);
  if (normalizedQuote === '' || normalizeText(cited) !== normalizedQuote) {
    return {
      ...base,
      valid: false,
      reason: 'quote mismatch: quote does not match the cited line range',
    };
  }

  const expectedHash = createHash('sha256').update(buffer).digest('hex');
  if (normalizeHash(evidence.content_sha256) !== expectedHash) {
    return {
      ...base,
      valid: false,
      reason: 'hash mismatch: content_sha256 does not match head file content',
    };
  }

  return { ...base, valid: true, reason: null };
}

/** Verifica la evidencia de todos los findings contra el head, en orden. */
async function verifyEvidence(
  review: Review,
  headDir: string,
): Promise<EvidenceValidation[]> {
  const results: EvidenceValidation[] = [];
  for (const finding of review.findings) {
    for (let i = 0; i < finding.evidence.length; i += 1) {
      results.push(await verifyEvidenceAgainstHead(headDir, finding, finding.evidence[i], i));
    }
  }
  return results;
}

/**
 * Degrada a `important` los blockers de origen `agent` sin ninguna evidencia
 * válida (array vacío o todas inválidas). Registra cada degradación.
 */
function applyDowngrades(
  findings: Finding[],
  evidenceValidations: EvidenceValidation[],
): { findings: Finding[]; downgrades: DowngradeRecord[] } {
  const downgrades: DowngradeRecord[] = [];
  const next = findings.map((finding) => {
    if (finding.origin === FindingOrigin.Agent && finding.severity === ReviewSeverity.Blocker) {
      const validCount = evidenceValidations.filter(
        (e) => e.finding_id === finding.id && e.valid,
      ).length;
      if (validCount === 0) {
        downgrades.push({
          finding_id: finding.id,
          from: ReviewSeverity.Blocker,
          to: ReviewSeverity.Important,
          reason: 'agent blocker has no valid evidence; downgraded to important',
        });
        return { ...finding, severity: ReviewSeverity.Important };
      }
    }
    return finding;
  });
  return { findings: next, downgrades };
}

/**
 * Exige `rule_id` no vacío y al menos una evidencia verificada en blockers de
 * origen `tool|policy|spec|ci`. Devuelve un issue por requisito faltante.
 */
function checkToolBackedBlockers(
  findings: Finding[],
  evidenceValidations: EvidenceValidation[],
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  for (const finding of findings) {
    if (finding.severity !== ReviewSeverity.Blocker || !TOOL_BACKED_ORIGINS.has(finding.origin)) {
      continue;
    }
    const hasRuleId = typeof finding.rule_id === 'string' && finding.rule_id.trim() !== '';
    if (!hasRuleId) {
      errors.push({
        field: `findings[${finding.id}].rule_id`,
        message: 'tool-backed blocker requires a non-empty rule_id',
        finding_id: finding.id,
      });
    }
    const hasValidEvidence = evidenceValidations.some(
      (e) => e.finding_id === finding.id && e.valid,
    );
    if (!hasValidEvidence) {
      errors.push({
        field: `findings[${finding.id}].evidence`,
        message: 'tool-backed blocker requires at least one verified evidence entry',
        finding_id: finding.id,
      });
    }
  }
  return errors;
}

/**
 * Verifica una evidencia `side: 'old'` contra el blob del merge-base (nunca
 * contra el checkout, que está en el head): path seguro, blob vía `git
 * cat-file`, bounds, quote normalizado y `content_sha256` = SHA-256 del blob.
 */
async function verifyEvidenceAgainstMergeBase(
  options: ReviewValidationOptions,
  finding: FindingV2,
  evidence: EvidenceV2,
  index: number,
): Promise<EvidenceValidation> {
  const base = {
    finding_id: finding.id,
    index,
    path: evidence.path,
    line: evidence.line,
    end_line: evidence.end_line,
  };

  const mergeBase = options.v2?.mergeBase;
  if (mergeBase === undefined) {
    return {
      ...base,
      valid: false,
      reason: 'missing-merge-base: merge-base is not available to verify side "old"',
    };
  }

  try {
    assertSafeEvidencePath(evidence.path);
  } catch {
    return {
      ...base,
      valid: false,
      reason: `invalid-path: ${evidence.path} is not a safe relative path within the merge-base`,
    };
  }

  // Un fallo de git (headDir sin repo, mergeBase inexistente) no debe tumbar
  // `validateReview`: es evidencia inválida con su reason, no una excepción.
  let blob: Awaited<ReturnType<typeof readBlobAt>>;
  try {
    blob = await readBlobAt(options.headDir, mergeBase, evidence.path);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ...base,
      valid: false,
      reason: `merge-base-unreadable: ${detail}`,
    };
  }
  if (blob === null) {
    return {
      ...base,
      valid: false,
      reason: `missing-path: ${evidence.path} does not exist in the merge-base`,
    };
  }

  const content = blob.toString('utf8');
  const lineCount = countLines(content);

  if (evidence.line < 1 || evidence.line > lineCount) {
    return {
      ...base,
      valid: false,
      reason: `line-bounds: line ${evidence.line} is out of range (file has ${lineCount} lines)`,
    };
  }
  if (evidence.end_line !== undefined) {
    if (evidence.end_line < evidence.line || evidence.end_line > lineCount) {
      return {
        ...base,
        valid: false,
        reason: `line-bounds: range ${evidence.line}..${evidence.end_line} is out of range (file has ${lineCount} lines)`,
      };
    }
  }

  const cited = extractCitedLines(content, evidence.line, evidence.end_line);
  const normalizedQuote = normalizeText(evidence.quote);
  if (normalizedQuote === '' || normalizeText(cited) !== normalizedQuote) {
    return {
      ...base,
      valid: false,
      reason: 'quote mismatch: quote does not match the cited line range',
    };
  }

  if (normalizeHash(evidence.content_sha256) !== sha256Hex(blob)) {
    return {
      ...base,
      valid: false,
      reason: 'hash mismatch: content_sha256 does not match merge-base blob',
    };
  }

  return { ...base, valid: true, reason: null };
}

/**
 * Verifica la evidencia de todos los findings v2: `side: 'new'` contra el head
 * (misma lógica que v1) y `side: 'old'` contra el blob del merge-base.
 */
async function verifyEvidenceV2(
  review: ReviewV2,
  options: ReviewValidationOptions,
): Promise<EvidenceValidation[]> {
  const results: EvidenceValidation[] = [];
  for (const finding of review.findings) {
    for (let i = 0; i < finding.evidence.length; i += 1) {
      const evidence = finding.evidence[i];
      if (evidence.side === 'old') {
        results.push(await verifyEvidenceAgainstMergeBase(options, finding, evidence, i));
      } else {
        results.push(await verifyEvidenceAgainstHead(options.headDir, finding, evidence, i));
      }
    }
  }
  return results;
}

/**
 * Degradaciones v2: conserva la regla v1 (blocker `agent` sin evidencia válida
 * → `important`) y añade que todo `important` sin evidencia válida baja a `nit`.
 * Un blocker `agent` sin evidencia encadena ambas (dos registros). Un `nit` no
 * se toca.
 */
function applyDowngradesV2(
  findings: FindingV2[],
  evidenceValidations: EvidenceValidation[],
): { findings: FindingV2[]; downgrades: DowngradeRecord[] } {
  const downgrades: DowngradeRecord[] = [];
  const next = findings.map((finding) => {
    const validCount = evidenceValidations.filter(
      (e) => e.finding_id === finding.id && e.valid,
    ).length;

    if (finding.origin === FindingOrigin.Agent && finding.severity === ReviewSeverity.Blocker) {
      if (validCount === 0) {
        downgrades.push({
          finding_id: finding.id,
          from: ReviewSeverity.Blocker,
          to: ReviewSeverity.Important,
          reason: 'agent blocker has no valid evidence; downgraded to important',
        });
        downgrades.push({
          finding_id: finding.id,
          from: ReviewSeverity.Important,
          to: ReviewSeverity.Nit,
          reason: 'important finding has no valid evidence; downgraded to nit',
        });
        return { ...finding, severity: ReviewSeverity.Nit };
      }
    }

    if (finding.severity === ReviewSeverity.Important && validCount === 0) {
      downgrades.push({
        finding_id: finding.id,
        from: ReviewSeverity.Important,
        to: ReviewSeverity.Nit,
        reason: 'important finding has no valid evidence; downgraded to nit',
      });
      return { ...finding, severity: ReviewSeverity.Nit };
    }

    return finding;
  });
  return { findings: next, downgrades };
}

/**
 * Regla (2): todo `blocker`/`important` v2 con `origin: tool|policy` exige un
 * `diagnostic_fingerprint` que coincida con un diagnóstico del pack
 * (`options.v2.diagnostics`) con el mismo `rule_id`, `path` y `line`.
 */
function checkFingerprintV2(
  findings: FindingV2[],
  diagnostics: Diagnostic[],
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  for (const finding of findings) {
    if (finding.severity !== ReviewSeverity.Blocker && finding.severity !== ReviewSeverity.Important) {
      continue;
    }
    if (finding.origin !== FindingOrigin.Tool && finding.origin !== FindingOrigin.Policy) {
      continue;
    }
    const fp = finding.diagnostic_fingerprint;
    const ruleId = finding.rule_id ?? '(no rule_id)';
    const location = `${finding.path}:${finding.start_line}`;
    if (typeof fp !== 'string' || fp.trim() === '') {
      errors.push({
        field: `findings[${finding.id}].diagnostic_fingerprint`,
        finding_id: finding.id,
        message: `finding ${finding.id}: diagnostic_fingerprint is missing; matches no pack diagnostic for ${ruleId} at ${location}`,
      });
      continue;
    }
    const match = diagnostics.some(
      (d) =>
        d.fingerprint === fp &&
        d.rule_id === finding.rule_id &&
        d.path === finding.path &&
        d.line === finding.start_line,
    );
    if (!match) {
      errors.push({
        field: `findings[${finding.id}].diagnostic_fingerprint`,
        finding_id: finding.id,
        message: `finding ${finding.id}: diagnostic_fingerprint ${fp} matches no pack diagnostic for ${ruleId} at ${location}`,
      });
    }
  }
  return errors;
}

/**
 * Regla (3): todo `blocker`/`important` v2 exige al menos una evidencia válida
 * que ancle su `path` y cubra su rango principal `start_line..end_line`.
 */
function checkAnchoringV2(
  findings: FindingV2[],
  evidenceValidations: EvidenceValidation[],
): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  for (const finding of findings) {
    if (finding.severity !== ReviewSeverity.Blocker && finding.severity !== ReviewSeverity.Important) {
      continue;
    }
    const start = finding.start_line;
    const end = finding.end_line ?? finding.start_line;
    const anchored = evidenceValidations.some(
      (e) =>
        e.finding_id === finding.id &&
        e.valid &&
        e.path === finding.path &&
        e.line <= start &&
        (e.end_line ?? e.line) >= end,
    );
    if (!anchored) {
      errors.push({
        field: `findings[${finding.id}].evidence`,
        finding_id: finding.id,
        message: `finding ${finding.id}: no valid evidence anchors ${finding.path}:${start}-${end}`,
      });
    }
  }
  return errors;
}

/** `true` si `value` es un objeto plano (no array ni null). */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}


/**
 * Errores de la regla de acknowledgment de salud del pack. Sin `options.pack`
 * (validación local con `worktree_path`) devuelve `[]`: la regla no aplica.
 */
function packHealthErrors(
  options: ReviewValidationOptions,
  findings: readonly Finding[],
): ValidationIssue[] {
  if (options.pack === undefined) {
    return [];
  }
  const health = computePackHealth(options.pack);
  return healthAcknowledgmentErrors(health, findings, options.pack.policy.rules);
}

/**
 * Valida un `Review` v1 JSON: esquema cerrado, evidencia contra el head,
 * degradación de blockers `agent` sin evidencia válida, exigencia de
 * `rule_id`+evidencia en blockers tool-backed, y cálculo determinista del
 * veredicto/evento con la gate. Nunca lanza por datos inválidos: devuelve
 * `valid: false` con `errors`.
 */
async function validateReviewV1(
  input: unknown,
  options: ReviewValidationOptions,
): Promise<ValidationReport> {
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((issue) => describeIssue(issue, input)),
      review: null,
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const review = parsed.data as Review;

  const identityErrors: ValidationIssue[] = [];
  if (options.expectedHeadSha !== undefined && review.head_sha !== options.expectedHeadSha) {
    identityErrors.push({
      field: 'head_sha',
      message: `review is for ${review.head_sha}, head is ${options.expectedHeadSha}`,
    });
  }
  if (options.expectedPackHash !== undefined && review.pack_hash !== options.expectedPackHash) {
    identityErrors.push({
      field: 'pack_hash',
      message: `review pack_hash is ${review.pack_hash}, head pack is ${options.expectedPackHash}`,
    });
  }
  if (identityErrors.length > 0) {
    return {
      valid: false,
      errors: identityErrors,
      review: null,
      findings: review.findings,
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const duplicate = findDuplicateId(review.findings);
  if (duplicate !== null) {
    return {
      valid: false,
      errors: [
        { field: 'findings', message: `duplicate finding id "${duplicate}"`, finding_id: duplicate },
      ],
      review: null,
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const evidenceValidations = await verifyEvidence(review, options.headDir);
  const { findings: downgraded, downgrades } = applyDowngrades(
    review.findings,
    evidenceValidations,
  );

  const ruleErrors = [
    ...checkToolBackedBlockers(downgraded, evidenceValidations),
    ...packHealthErrors(options, downgraded),
  ];
  if (ruleErrors.length > 0) {
    return {
      valid: false,
      errors: ruleErrors,
      review: null,
      findings: downgraded,
      evidence: evidenceValidations,
      downgrades,
      verdict: null,
      event: null,
    };
  }

  const verdict = computeVerdict(downgraded, options.author, options.publisher);

  const validated: ValidatedReview = {
    ...review,
    findings: downgraded,
    verdict,
  };

  return {
    valid: true,
    errors: [],
    review: validated,
    findings: downgraded,
    evidence: evidenceValidations,
    downgrades,
    verdict,
    event: verdict.event,
  };
}

/**
 * Valida un `Review` v2 JSON: sin `verdict` ni `pack_hash`; identidad por
 * `source_hash`/`evidence_hash`; evidencia por lado (`new` contra el head,
 * `old` contra el blob del merge-base); y las reglas (1)-(4) de evidencia v2:
 * degradaciones, fingerprint tool-backed y anclaje. La regla (5) (inline fuera
 * del diff) vive en el renderer.
 */
async function validateReviewV2(
  input: unknown,
  options: ReviewValidationOptions,
): Promise<ValidationReport> {
  // Campos prohibidos en v2, chequeados sobre el objeto crudo (zod los strip).
  const declared: ValidationIssue[] = [];
  if (isObject(input)) {
    if ('verdict' in input) {
      declared.push({ field: 'verdict', message: 'v2 review must omit verdict; the gate computes it' });
    }
    if ('pack_hash' in input) {
      declared.push({
        field: 'pack_hash',
        message: 'v2 review must omit pack_hash; use source_hash and evidence_hash',
      });
    }
  }
  if (declared.length > 0) {
    return {
      valid: false,
      errors: declared,
      review: null,
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  // Fail-closed: validar un Review v2 exige el contexto del pack v2. Un caller
  // que no lo pasa (p. ej. la publicación v1 o un snapshot local-only) no
  // valida v2 con reglas a medias; se rechaza hasta que F3 lo cablee.
  const v2Context = options.v2;
  if (v2Context === undefined) {
    return {
      valid: false,
      errors: [
        {
          field: 'schema_version',
          message:
            'v2 review requires the v2 pack context (options.v2 with mergeBase and diagnostics); caller must supply it',
        },
      ],
      review: null,
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const parsed = reviewSchemaV2.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((issue) => describeIssue(issue, input, true)),
      review: null,
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const review = parsed.data as ReviewV2;

  const identityErrors: ValidationIssue[] = [];
  if (options.expectedHeadSha !== undefined && review.head_sha !== options.expectedHeadSha) {
    identityErrors.push({
      field: 'head_sha',
      message: `review is for ${review.head_sha}, head is ${options.expectedHeadSha}`,
    });
  }
  if (v2Context.expectedSourceHash !== undefined && review.source_hash !== v2Context.expectedSourceHash) {
    identityErrors.push({
      field: 'source_hash',
      message: `review source_hash is ${review.source_hash}, head pack is ${v2Context.expectedSourceHash}`,
    });
  }
  if (
    v2Context.expectedEvidenceHash !== undefined &&
    review.evidence_hash !== v2Context.expectedEvidenceHash
  ) {
    identityErrors.push({
      field: 'evidence_hash',
      message: `review evidence_hash is ${review.evidence_hash}, head pack is ${v2Context.expectedEvidenceHash}`,
    });
  }
  if (identityErrors.length > 0) {
    return {
      valid: false,
      errors: identityErrors,
      review: null,
      findings: review.findings,
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const duplicate = findDuplicateId(review.findings);
  if (duplicate !== null) {
    return {
      valid: false,
      errors: [
        { field: 'findings', message: `duplicate finding id "${duplicate}"`, finding_id: duplicate },
      ],
      review: null,
      findings: [],
      evidence: [],
      downgrades: [],
      verdict: null,
      event: null,
    };
  }

  const evidenceValidations = await verifyEvidenceV2(review, options);
  const { findings: downgraded, downgrades } = applyDowngradesV2(
    review.findings,
    evidenceValidations,
  );

  const ruleErrors = [
    ...checkFingerprintV2(downgraded, v2Context.diagnostics),
    ...checkAnchoringV2(downgraded, evidenceValidations),
    ...packHealthErrors(options, downgraded),
  ];
  if (ruleErrors.length > 0) {
    return {
      valid: false,
      errors: ruleErrors,
      review: null,
      findings: downgraded,
      evidence: evidenceValidations,
      downgrades,
      verdict: null,
      event: null,
    };
  }

  const verdict = computeVerdict(downgraded, options.author, options.publisher);

  const validated: ValidatedReviewV2 = {
    ...review,
    findings: downgraded,
    verdict,
  };

  return {
    valid: true,
    errors: [],
    review: validated,
    findings: downgraded,
    evidence: evidenceValidations,
    downgrades,
    verdict,
    event: verdict.event,
  };
}

/**
 * Punto de entrada de validación: enruta por `schema_version`. `"2"` aplica las
 * reglas de evidencia v2; cualquier otro valor usa la rama v1 (que sigue
 * fallando con `unsupported schema_version` para valores desconocidos).
 */
export async function validateReview(
  input: unknown,
  options: ReviewValidationOptions,
): Promise<ValidationReport> {
  if (isV2ReviewInput(input)) {
    return validateReviewV2(input, options);
  }
  return validateReviewV1(input, options);
}

/** ¿El input crudo es un `Review` con `schema_version: "2"`? */
export function isV2ReviewInput(input: unknown): boolean {
  return isObject(input) && input.schema_version === ReviewSchemaVersion.V2;
}
