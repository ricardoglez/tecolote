import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PackVersion,
  SymbolsProvider,
  SymbolsStatus,
  type AssembleReviewPackInput,
  type BuildReviewPackFromWorktreeInput,
  type BuildReviewPackInput,
  type CanonicalPackPayload,
  type ChangedFile,
  type ChangedFileContentHashes,
  type ChangedFileV2,
  type DeclarativeSpecs,
  type ReviewLimits,
  type ReviewPack,
  type ReviewPackPayload,
  type ReviewPackV2,
  type ReviewPolicy,
  type ReviewPolicyV2,
  type ReviewPrSummary,
  type ReviewSourceHashOptions,
  type ReviewSourceHashResult,
  type ReviewSymbols,
  type SourceHashInput,
  type TruncationLimits,
} from '../types/review.types.js';
import { detectAnalyzers, runAnalyzers } from './analyzers/registry.js';
import { compareByTool, sortAndDedupeDiagnostics } from './analyzers/normalize.js';
import type { AnalyzerContext } from './analyzers/types.js';
import { canonicalJson, computePackHash } from './canonical.js';
import { computeChangedFileContentHashes } from './content-hash.js';
import { parseUnifiedDiff } from './diff.js';
import {
  computeEvidenceHash,
  computeSourceHash,
  normalizeCanonicalEvidence,
  normalizeCanonicalList,
} from './hash.js';
import { loadPolicy, loadPolicyV2 } from './policy.js';
import { buildDeclarativeSpecsSection, buildSpecsSection } from './specs.js';
import { buildSymbolsSection } from './symbols.js';
import { ValidationError } from '../errors.js';
import { defaultReviewContext, withReviewLease } from './context.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

export { canonicalJson, computePackHash };

/** Secciones cuya ausencia invalida un pack (debe nombrarse en el error). */
const REQUIRED_SECTIONS = ['changed_files', 'specs'] as const;

/**
 * Devuelve la lista de secciones requeridas ausentes del payload. Una lista
 * vacía significa que el pack tiene todas las secciones obligatorias.
 */
export function validateRequiredSections(pack: ReviewPackPayload): string[] {
  const missing: string[] = [];
  for (const section of REQUIRED_SECTIONS) {
    const value = pack[section];
    if (value === undefined || value === null) {
      missing.push(section);
    }
  }
  return missing;
}

/** Lanza si al pack le falta `changed_files` o `specs`, nombrando la sección. */
export function assertRequiredSections(pack: ReviewPackPayload): void {
  const missing = validateRequiredSections(pack);
  if (missing.length > 0) {
    throw new Error(
      `ReviewPack missing required section${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`,
    );
  }
}

/**
 * Normaliza las partes volátiles de `specs` (sin mutar el objeto recibido) y
 * excluye `symbols`: es enriquecimiento heurístico (provider + confidence, no
 * determinista por contrato) y no debe alterar `pack_hash` entre máquinas.
 * La normalización de la evidencia vive en `hash.ts` (compartida con los hashes
 * v2) para no acoplarla a este módulo.
 */
function canonicalizePayload(payload: ReviewPackPayload): CanonicalPackPayload {
  const { symbols: _symbols, ...deterministic } = payload;
  const specs = deterministic.specs;
  const list = specs.list;
  return {
    ...deterministic,
    specs: {
      ...specs,
      validation: normalizeCanonicalEvidence(specs.validation),
      ...(list !== undefined && { list: normalizeCanonicalList(list) }),
    },
  };
}

/**
 * Elimina del pack los campos no canónicos (`pack_hash`, `symbols`) y
 * normaliza la volatilidad de la evidencia de `specs` (tiempos relativos y
 * orden de `openspec list`) para obtener el payload canónico que entra al
 * hash. El pack original conserva los crudos.
 */
export function buildCanonicalPayload(pack: ReviewPack): CanonicalPackPayload {
  const { pack_hash: _packHash, ...payload } = pack;
  return canonicalizePayload(payload);
}

/** Hash SHA-256 del payload canónico del pack (excluye hash y metadata volátil). */
export function computePackHashFor(pack: ReviewPack): string {
  return computePackHash(buildCanonicalPayload(pack));
}

/**
 * Comparación de paths ascendente determinista (por código UTF-16, sin locale).
 */
function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Truncado determinista: ordena por `path` ascendente y conserva los primeros
 * archivos que quepan en `max_files` y `max_diff_lines` (peso = additions +
 * deletions). Devuelve los archivos conservados y el objeto `limits` con
 * `truncated` y `omitted` (ordenado, sin duplicados).
 */
export function truncateChangedFiles(
  changedFiles: ChangedFile[],
  input: TruncationLimits,
): { kept: ChangedFile[]; limits: ReviewLimits } {
  const sorted = [...changedFiles].sort((a, b) => comparePaths(a.path, b.path));

  const kept: ChangedFile[] = [];
  const omitted = new Set<string>();
  let diffLines = 0;

  for (const file of sorted) {
    const weight = file.additions + file.deletions;
    if (kept.length < input.max_files && diffLines + weight <= input.max_diff_lines) {
      kept.push(file);
      diffLines += weight;
    } else {
      omitted.add(file.path);
    }
  }

  const omittedSorted = [...omitted].sort(comparePaths);

  return {
    kept,
    limits: {
      max_files: input.max_files,
      max_diff_lines: input.max_diff_lines,
      truncated: omittedSorted.length > 0,
      omitted: omittedSorted,
    },
  };
}

/** Resuelve la sección `symbols`: usa la calculada por el proveedor o cae a skipped/unavailable. */
function resolveSymbols(policy: ReviewPolicy, computed?: ReviewSymbols): ReviewSymbols {
  if (computed !== undefined) {
    return computed;
  }
  if (policy.symbols === SymbolsProvider.Codegraph) {
    return {
      status: SymbolsStatus.Unavailable,
      provider: SymbolsProvider.Codegraph,
      confidence: null,
      reason:
        'symbols not computed: buildReviewPack computes it; pass the symbols section to assembleReviewPack',
    };
  }
  return {
    status: SymbolsStatus.Skipped,
    provider: SymbolsProvider.None,
    confidence: null,
    reason: null,
  };
}

/**
 * Tipo de retorno de los builders según cómo se declare `packVersion`:
 * literal `V2` → `ReviewPackV2`; literal `V1` o ausencia de la clave →
 * `ReviewPack`; variable `PackVersion` o `PackVersion | undefined` →
 * `ReviewPack | ReviewPackV2`. El genérico condicional de la firma pública
 * resuelve el caso exacto en lugar de estrechar el retorno sólo con el literal
 * `V2` (como hacían las sobrecargas anteriores, que degradaban cualquier
 * variable al segundo overload y mentían en el tipo estático).
 */
type PackVersionReturn<T extends { packVersion?: PackVersion }> =
  T extends { packVersion: PackVersion.V2 }
    ? ReviewPackV2
    : T extends { packVersion: PackVersion.V1 }
      ? ReviewPack
      : 'packVersion' extends keyof T
        ? ReviewPack | ReviewPackV2
        : ReviewPack;

/** Exige la policy v2 (con `source_sha256`) para ensamblar un pack v2. */
function requirePolicyV2(policy: ReviewPolicy | ReviewPolicyV2): ReviewPolicyV2 {
  if (!('source_sha256' in policy)) {
    throw new Error(
      'v2 pack requires policy.source_sha256: load the policy with loadPolicyV2 instead of loadPolicy',
    );
  }
  return policy;
}

/**
 * Payload v1 congelado: quita `source_sha256` si el caller pasó una policy v2
 * (`assembleReviewPack` la acepta en el tipo por la rama v2; v1 no la emite).
 */
function toPolicyV1(policy: ReviewPolicy | ReviewPolicyV2): ReviewPolicy {
  if (!('source_sha256' in policy)) {
    return policy;
  }
  const { source_sha256: _sourceSha256, ...v1 } = policy;
  return v1;
}

/** Payload v1 congelado: quita los hashes de contenido v2 de un archivo. */
function toChangedFileV1(file: ChangedFile | ChangedFileV2): ChangedFile {
  if (!('head_content_sha256' in file)) {
    return file;
  }
  const { head_content_sha256: _head, merge_base_content_sha256: _mergeBase, ...v1 } = file;
  return v1;
}

/**
 * Arma los `ChangedFileV2` conservados a partir de los hashes de contenido.
 * Un archivo conservado sin hash es un error (los truncados no se hashean).
 */
function withContentHashes(
  kept: ChangedFile[],
  contentHashes: ChangedFileContentHashes[] | undefined,
): ChangedFileV2[] {
  const byPath = new Map((contentHashes ?? []).map((entry) => [entry.path, entry]));
  return kept.map((file) => {
    const hashes = byPath.get(file.path);
    if (hashes === undefined) {
      throw new Error(`v2 pack requires content hashes for changed file: ${file.path}`);
    }
    return {
      ...file,
      head_content_sha256: hashes.head_content_sha256,
      merge_base_content_sha256: hashes.merge_base_content_sha256,
    };
  });
}

/**
 * Arma el `SourceHashInput` v2 de forma idéntica para `assembleReviewPack`
 * (v2) y `computeReviewSourceHashFromWorktree`: `changed_files` y `policy` son
 * los v2, `specs` sólo lo declarativo (`has_openspec`/`requirements`) y
 * `limits` sólo `max_files`/`max_diff_lines`. Un único punto de armado evita
 * que las dos rutas diverjan y produzcan hashes distintos.
 */
function buildSourceHashInput(input: {
  repo: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  mergeBase: string;
  changedFiles: ChangedFileV2[];
  specs: DeclarativeSpecs;
  policy: ReviewPolicyV2;
  limits: ReviewLimits;
}): SourceHashInput {
  const { repo, prNumber, baseSha, headSha, mergeBase, changedFiles, specs, policy, limits } = input;
  return {
    repo,
    pr_number: prNumber,
    base_sha: baseSha,
    head_sha: headSha,
    merge_base: mergeBase,
    changed_files: changedFiles,
    specs: { has_openspec: specs.has_openspec, requirements: specs.requirements },
    policy,
    limits: { max_files: limits.max_files, max_diff_lines: limits.max_diff_lines },
  };
}

/**
 * Ensambla un ReviewPack completo a partir de piezas ya calculadas. Es una
 * función pura (sin git ni filesystem): aplica el truncado determinista con
 * `policy.limits`, fija `coverage`/`symbols`/`diagnostics` por defecto y calcula
 * `pack_hash` (v1) o `source_hash`/`evidence_hash` (v2) sobre el payload
 * canónico (sin metadata volátil ni `symbols`).
 *
 * v1 (default) queda byte-idéntico al comportamiento previo.
 */
export function assembleReviewPack<const T extends AssembleReviewPackInput>(
  input: T,
): PackVersionReturn<T>;
export function assembleReviewPack(
  input: AssembleReviewPackInput,
): ReviewPack | ReviewPackV2 {
  const {
    repo,
    prNumber,
    baseSha,
    headSha,
    mergeBase,
    changedFiles,
    specs,
    ci,
    policy,
    contentHashes,
    coverage,
    diagnostics,
    symbols,
    packVersion,
  } = input;

  const { kept, limits } = truncateChangedFiles(changedFiles, policy.limits);

  // Orden canónico aplicado aunque el caller pase cobertura/diagnósticos
  // desordenados: `coverage.analyzers` por `tool`, diagnósticos por
  // `(path, line, tool, rule_id, fingerprint)` sin duplicados exactos.
  const analyzers = [...(coverage?.analyzers ?? [])].sort(compareByTool);
  // ARQ-12/F4: tras el truncado de archivos, sólo sobreviven los diagnósticos
  // cuyo `path` quedó en `changed_files` (los del resto se descartan).
  const keptPaths = new Set(kept.map((file) => file.path));
  const orderedDiagnostics = sortAndDedupeDiagnostics(
    (diagnostics ?? []).filter((diagnostic) => keptPaths.has(diagnostic.path)),
  );
  const symbolsSection = resolveSymbols(policy, symbols);

  if ((packVersion ?? PackVersion.V1) === PackVersion.V2) {
    const policyV2 = requirePolicyV2(policy);
    const filesV2 = withContentHashes(kept, contentHashes);
    const sourceHash = computeSourceHash(
      buildSourceHashInput({
        repo,
        prNumber,
        baseSha,
        headSha,
        mergeBase,
        changedFiles: filesV2,
        specs,
        policy: policyV2,
        limits,
      }),
    );
    const evidenceHash = computeEvidenceHash({
      source_hash: sourceHash,
      ci,
      specs: {
        status: specs.status,
        validation: specs.validation,
        ...(specs.list !== undefined && { list: specs.list }),
      },
      coverage: { analyzers },
      diagnostics: orderedDiagnostics,
      limits: { truncated: limits.truncated, omitted: limits.omitted },
    });

    const pack: ReviewPackV2 = {
      schema_version: 1,
      pack_version: PackVersion.V2,
      repo,
      pr_number: prNumber,
      base_sha: baseSha,
      head_sha: headSha,
      merge_base: mergeBase,
      changed_files: filesV2,
      specs,
      ci,
      policy: policyV2,
      limits,
      coverage: { analyzers },
      symbols: symbolsSection,
      diagnostics: orderedDiagnostics,
      source_hash: sourceHash,
      evidence_hash: evidenceHash,
    };

    assertRequiredSections(pack);
    return pack;
  }

  const payload: ReviewPackPayload = {
    schema_version: 1,
    pack_version: PackVersion.V1,
    repo,
    pr_number: prNumber,
    base_sha: baseSha,
    head_sha: headSha,
    merge_base: mergeBase,
    changed_files: kept.map(toChangedFileV1),
    specs,
    ci,
    policy: toPolicyV1(policy),
    limits,
    coverage: { analyzers },
    symbols: symbolsSection,
    diagnostics: orderedDiagnostics,
  };

  assertRequiredSections(payload);
  return { ...payload, pack_hash: computePackHash(canonicalizePayload(payload)) };
}

/** Ejecuta `git diff` sin shell ni configuración global del usuario. */
async function runGitDiff(
  mergeBase: string,
  headSha: string,
  cwd: string,
  timeoutMs?: number,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      [
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        mergeBase,
        headSha,
      ],
      {
        cwd,
        timeout: timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      },
    );
    return stdout;
  } catch (error) {
    const cause = error as { stdout?: string; stderr?: string; message?: string };
    const detail = cause.stderr ?? cause.message ?? 'git diff failed';
    throw new Error(detail.trim() || 'git diff failed');
  }
}

/**
 * Orquestador real: prepara un worktree aislado, corre el diff contra el
 * merge-base, carga policy y specs, y ensambla el pack. Garantiza la limpieza
 * del worktree en éxito y error (delegado en `withWorktree`).
 */
export async function buildReviewPackFromWorktree<const T extends BuildReviewPackFromWorktreeInput>(
  input: T,
): Promise<PackVersionReturn<T>>;
export async function buildReviewPackFromWorktree(
  input: BuildReviewPackFromWorktreeInput,
): Promise<ReviewPack | ReviewPackV2> {
  const { headDir, mergeBase, repo, prNumber, baseSha, headSha, ci, timeoutMs, runChecks, packVersion } =
    input;

  const diff = await runGitDiff(mergeBase, headSha, headDir, timeoutMs);
  const changedFiles = parseUnifiedDiff(diff);
  const wantsV2 = (packVersion ?? PackVersion.V1) === PackVersion.V2;
  // v1 y v2 cargan la policy por separado: `loadPolicyV2` agrega el hash del
  // crudo (`source_sha256`) y el payload v1 no debe ganar ese campo.
  const policy = wantsV2
    ? await loadPolicyV2({ headDir, headSha, timeoutMs })
    : await loadPolicy(headDir);
  const specs = await buildSpecsSection(headDir, {
    timeoutMs,
    ...(input.env !== undefined ? { env: input.env } : {}),
  });

  // Los hashes de contenido se calculan sólo para v2 y sólo sobre los archivos
  // que el pack conserva (el truncado es determinista con `policy.limits`).
  const contentHashes = wantsV2
    ? await computeChangedFileContentHashes({
        headDir,
        headSha,
        mergeBase,
        paths: truncateChangedFiles(changedFiles, policy.limits).kept.map((file) => file.path),
        timeoutMs,
      })
    : undefined;

  // Adaptadores opcionales dentro del mismo worktree aislado. Sin
  // `run_checks: true` no se ejecuta ningún binario de analizador/check.
  const analyzerCtx: AnalyzerContext = {
    headDir,
    changedFiles,
    policy,
    runChecks: runChecks ?? false,
    timeoutMs,
  };
  const adapters = await detectAnalyzers(analyzerCtx);
  const { coverage, diagnostics } = await runAnalyzers(adapters, analyzerCtx);
  const symbols = await buildSymbolsSection({
    headDir,
    changedFiles,
    policy,
    timeoutMs,
    runner: input.symbolsRunner,
  });

  return assembleReviewPack({
    repo,
    prNumber,
    baseSha,
    headSha,
    mergeBase,
    changedFiles,
    specs,
    ci,
    policy,
    ...(contentHashes !== undefined && { contentHashes }),
    coverage,
    diagnostics,
    symbols,
    packVersion,
  });
}

/**
 * Calcula `source_hash` con una ruta source-only, sin reconstruir el pack
 * completo: `git diff` → `parseUnifiedDiff` → `loadPolicyV2` (con
 * `source_sha256`) → specs declarativo → truncado → hashes de contenido →
 * `computeSourceHash`. No ejecuta CI, CLI de openspec, analyzers ni símbolos.
 * El `source_hash` es idéntico al del pack v2 (`assembleReviewPack`) para los
 * mismos datos, porque ambos arman el `SourceHashInput` con el mismo helper.
 */
export async function computeReviewSourceHashFromWorktree(
  options: ReviewSourceHashOptions,
): Promise<ReviewSourceHashResult> {
  const { headDir, mergeBase, repo, prNumber, baseSha, headSha, timeoutMs } = options;

  const diff = await runGitDiff(mergeBase, headSha, headDir, timeoutMs);
  const changedFiles = parseUnifiedDiff(diff);
  const policy = await loadPolicyV2({ headDir, headSha, timeoutMs });
  const specs = await buildDeclarativeSpecsSection(headDir);

  const { kept, limits } = truncateChangedFiles(changedFiles, policy.limits);
  const contentHashes = await computeChangedFileContentHashes({
    headDir,
    headSha,
    mergeBase,
    paths: kept.map((file) => file.path),
    timeoutMs,
  });
  const filesV2 = withContentHashes(kept, contentHashes);

  const source_hash = computeSourceHash(
    buildSourceHashInput({
      repo,
      prNumber,
      baseSha,
      headSha,
      mergeBase,
      changedFiles: filesV2,
      specs,
      policy,
      limits,
    }),
  );

  return { source_hash };
}

export async function buildReviewPack<const T extends BuildReviewPackInput>(
  input: T,
): Promise<PackVersionReturn<T>>;
export async function buildReviewPack(
  input: BuildReviewPackInput,
): Promise<ReviewPack | ReviewPackV2> {
  const { source, prNumber, baseSha, headSha, token, timeoutMs } = input;

  if (!input.repo.includes('/')) {
    throw new ValidationError(`repo must be "owner/repo", got "${input.repo}"`);
  }
  const slash = input.repo.indexOf('/');
  const owner = input.repo.slice(0, slash);
  const repoName = input.repo.slice(slash + 1);
  return withReviewLease(
    input.context ?? defaultReviewContext,
    {
      owner,
      repo: repoName,
      headSha,
      worktree: { source, baseSha, headSha, token, timeoutMs, prNumber },
    },
    (ctx) => buildReviewPackFromWorktree({ ...input, headDir: ctx.path, mergeBase: ctx.mergeBase }),
  );
}

/** Extrae head/base sha (y refs) de la respuesta cruda de `GET /pulls/{n}`. */
export function extractPrSummary(pr: unknown): ReviewPrSummary {
  const value = pr as {
    head?: { sha?: unknown; ref?: unknown } | null;
    base?: { sha?: unknown; ref?: unknown } | null;
  };
  const headSha = typeof value?.head?.sha === 'string' ? value.head.sha : '';
  const baseSha = typeof value?.base?.sha === 'string' ? value.base.sha : '';
  const headRef = typeof value?.head?.ref === 'string' ? value.head.ref : '';
  const baseRef = typeof value?.base?.ref === 'string' ? value.base.ref : '';
  if (!headSha || !baseSha) {
    throw new Error('Pull request is missing its head or base commit sha');
  }
  return { headSha, baseSha, headRef, baseRef };
}

/** Deriva la URL git del repo a partir de la base URL de Gitea (sin `/api/v1`). */
export function buildRepoSource(baseUrl: string, owner: string, repo: string): string {
  const trimmed = baseUrl.trim().replace(/\/$/, '');
  const withoutApi = trimmed.endsWith('/api/v1') ? trimmed.slice(0, -'/api/v1'.length) : trimmed;
  return `${withoutApi}/${owner}/${repo}.git`;
}
