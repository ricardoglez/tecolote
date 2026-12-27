/**
 * Tipos del ReviewPack canónico (change `deterministic-review`).
 *
 * Todos los tipos viven aquí (nunca inline en los módulos de implementación).
 * Los enums son cerrados a propósito: el pack es una evidencia determinista y
 * los estados deben ser comparables byte a byte entre corridas.
 */

import type {
  CombinedStatusResponse,
  GiteaUser,
  PullReviewScan,
  SubmitReviewOptions,
  SubmitReviewResult,
} from './client.types.js';

/** Estado de ejecución de un binario de analizador (nivel de runner). */
export type AnalyzerCommandStatus = 'ran' | 'unavailable' | 'timed_out' | 'skipped';

/** Resultado normalizado de ejecutar un binario de analizador en un cwd. */
export interface AnalyzerCommandResult {
  status: AnalyzerCommandStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  reason?: string;
}

/** Ejecuta un binario/args en un cwd con timeout; inyectable en tests. */
export type AnalyzerCommandRunner = (
  bin: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; maxOutputChars?: number },
) => Promise<AnalyzerCommandResult>;

/** Versión del esquema del pack (`v1` por defecto; `v2` opt-in). */
export enum PackVersion {
  V1 = 'v1',
  V2 = 'v2',
}

/** Estado de un archivo dentro del diff. */
export enum ChangedFileStatus {
  Added = 'added',
  Modified = 'modified',
  Deleted = 'deleted',
  Renamed = 'renamed',
  Copied = 'copied',
}

/** Estado de ejecución de un adaptador / comando de evidencia. */
export enum CoverageStatus {
  Ran = 'ran',
  Skipped = 'skipped',
  Unavailable = 'unavailable',
  TimedOut = 'timed_out',
  /** La salida del analyzer vino malformada o truncada y no se pudo parsear. */
  ParseFailed = 'parse_failed',
}

/** Estado del snapshot de CI del head. */
export enum CiState {
  Success = 'success',
  Pending = 'pending',
  Failure = 'failure',
  Error = 'error',
  NoChecks = 'no_checks',
  Unavailable = 'unavailable',
}

/** Estado de la política `.tecolote.yaml`. */
export enum PolicyStatus {
  Valid = 'valid',
  Missing = 'missing',
  Invalid = 'invalid',
}

/** Estado de la sección de símbolos. */
export enum SymbolsStatus {
  Skipped = 'skipped',
  Unavailable = 'unavailable',
  Ok = 'ok',
}

/** Sección de origen de un requirement OpenSpec. */
export enum RequirementSection {
  Added = 'ADDED',
  Modified = 'MODIFIED',
  Removed = 'REMOVED',
  Master = 'MASTER',
}

/** Estado de un comando de evidencia (p. ej. `openspec validate`). */
export enum CommandStatus {
  Ran = 'ran',
  Unavailable = 'unavailable',
  Skipped = 'skipped',
}

/** Proveedor de símbolos configurable en `.tecolote.yaml`. */
export enum SymbolsProvider {
  None = 'none',
  Codegraph = 'codegraph',
}

/** Rango contiguo de líneas (inclusivo, 1-based). */
export interface LineRange {
  start: number;
  end: number;
}

/** Líneas cambiadas agregadas por lado del diff (nuevo y viejo). */
export interface ChangedLineRanges {
  /** Líneas del lado nuevo (agregadas/modificadas). */
  new: LineRange[];
  /** Líneas del lado viejo (borradas). */
  old: LineRange[];
}

/** Un hunk del diff unificado. */
export interface DiffHunk {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  changed_line_ranges: ChangedLineRanges;
}

/** Un archivo cambiado dentro del diff. */
export interface ChangedFile {
  path: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  /** Lenguaje detectado por extensión, o `null` si no se conoce. */
  language: string | null;
  binary: boolean;
  hunks: DiffHunk[];
  /** Líneas cambiadas agregadas a nivel de archivo (unión de hunks). */
  changed_line_ranges: ChangedLineRanges;
}

/** Límites de truncado y resultado de truncado. */
export interface ReviewLimits {
  max_files: number;
  max_diff_lines: number;
  truncated: boolean;
  omitted: string[];
}

/** Un check configurado en `.tecolote.yaml`. */
export interface PolicyCheck {
  id: string;
  run: string;
  timeout_seconds?: number;
  changed_lines_only?: boolean;
}

/** Límites declarados en la política. */
export interface PolicyLimits {
  max_files: number;
  max_diff_lines: number;
}

/** Política del repositorio (`.tecolote.yaml` v1) ya validada. */
export interface ReviewPolicy {
  status: PolicyStatus;
  /** Detalle del error de parseo/validación cuando `status` es `invalid`. */
  error?: string;
  symbols: SymbolsProvider;
  checks: PolicyCheck[];
  rules: string[];
  limits: PolicyLimits;
}

/** Un requirement OpenSpec extraído con ancla de archivo/línea. */
export interface ReviewRequirement {
  name: string;
  text: string;
  path: string;
  line: number;
  section: RequirementSection;
}

/** Evidencia de un comando de validación ejecutado contra el head. */
export interface CommandEvidence {
  status: CommandStatus;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** Sección de OpenSpec del pack. */
export interface ReviewSpecs {
  has_openspec: boolean;
  status: CommandStatus;
  requirements: ReviewRequirement[];
  validation: CommandEvidence;
  /** Evidencia del comando `openspec list` (omitida sólo en repos sin `openspec/`). */
  list?: CommandEvidence;
}

/** Sección declarativa de OpenSpec: sólo lo que entra en `source_hash`. */
export interface DeclarativeSpecs {
  has_openspec: boolean;
  requirements: ReviewSpecs['requirements'];
}

/** Una entrada de status de CI normalizada. */
export interface CiStatusEntry {
  context: string;
  status: string;
  description: string;
  target_url: string;
}

/** Snapshot de CI del head. */
export interface ReviewCi {
  state: CiState;
  total_count: number;
  statuses: CiStatusEntry[];
  /** Detalle del error HTTP cuando `state` es `unavailable`. */
  error?: string;
}

/** Cobertura de un analizador/adaptador. */
export interface AnalyzerCoverage {
  tool: string;
  status: CoverageStatus;
  version?: string;
  reason?: string;
}

/** Cobertura agregada de los adaptadores configurados. */
export interface ReviewCoverage {
  analyzers: AnalyzerCoverage[];
}

/** Ubicación de un símbolo reportado por un proveedor heurístico. */
export interface SymbolLocation {
  name: string;
  kind: string;
  path: string;
  line: number;
}

/** Sección de símbolos (proveedor opcional, p. ej. CodeGraph). */
export interface ReviewSymbols {
  status: SymbolsStatus;
  provider: string | null;
  confidence: number | null;
  reason: string | null;
  /** Símbolos definidos en líneas cambiadas (heurístico, orden canónico). */
  changed_symbols?: SymbolLocation[];
  /** Callers de los símbolos cambiados (heurístico). */
  callers?: SymbolLocation[];
  /** Callees de los símbolos cambiados (heurístico). */
  callees?: SymbolLocation[];
  /** Tests que el grafo considera afectados por los archivos cambiados. */
  impacted_tests?: string[];
}

/**
 * Severidad de un diagnóstico de analizador. Cerrado: los adapters sólo
 * emiten estos tres valores (un parser con severidad desconocida cae en
 * `Warning`).
 */
export enum DiagnosticSeverity {
  Error = 'error',
  Warning = 'warning',
  Info = 'info',
}

/** Diagnóstico normalizado de un analizador. */
export interface Diagnostic {
  tool: string;
  rule_id: string;
  path: string;
  line: number;
  end_line?: number;
  severity: DiagnosticSeverity;
  message: string;
  fingerprint: string;
  exit_code: number;
}

/**
 * Payload canónico del ReviewPack: todo lo que entra al hash. Excluye
 * `pack_hash` (derivado).
 */
export interface ReviewPackPayload {
  schema_version: number;
  pack_version: PackVersion;
  /** Repositorio fuente en formato `owner/repo`. */
  repo: string;
  pr_number: number;
  head_sha: string;
  base_sha: string;
  merge_base: string;
  changed_files: ChangedFile[];
  specs: ReviewSpecs;
  ci: ReviewCi;
  policy: ReviewPolicy;
  limits: ReviewLimits;
  coverage: ReviewCoverage;
  symbols: ReviewSymbols;
  diagnostics: Diagnostic[];
}

/** ReviewPack completo: payload canónico + hash derivado. */
export interface ReviewPack extends ReviewPackPayload {
  /** SHA-256 hex (64 chars) del payload canónico. */
  pack_hash: string;
}

/** Payload canónico que entra al hash: sin secciones heurísticas ni volátiles. */
export type CanonicalPackPayload = Omit<ReviewPackPayload, 'symbols'>;

/** Contexto para construir la sección `symbols` del ReviewPack. */
export interface SymbolsSectionContext {
  headDir: string;
  changedFiles: ChangedFile[];
  policy: ReviewPolicy;
  timeoutMs?: number;
  /** Presupuesto total de la sección (default `CODEGRAPH_SYMBOLS_BUDGET_MS`). */
  budgetMs?: number;
  runner?: AnalyzerCommandRunner;
}

/** Límites de entrada para el truncado determinista. */
export interface TruncationLimits {
  max_files: number;
  max_diff_lines: number;
}

/** Opciones para preparar un worktree aislado (read-only). */
export interface WorktreeOptions {
  /** Ruta local o URL remota del repositorio fuente. */
  source: string;
  baseSha: string;
  headSha: string;
  /** Token git opcional (sólo para URLs remotas). Nunca se loguea. */
  token?: string;
  /** Número de PR para el fallback `refs/pull/<n>/head` si el SHA no es alcanzable. */
  prNumber?: number;
  /** Timeout por comando git, en ms (default 60000). */
  timeoutMs?: number;
}

/** Contexto de un worktree preparado, con su función de limpieza. */
export interface WorktreeContext {
  /** Ruta absoluta del directorio de trabajo (checkout detached del head). */
  path: string;
  baseSha: string;
  headSha: string;
  mergeBase: string;
  /** Elimina el directorio temporal de forma idempotente. */
  cleanup: () => Promise<void>;
}

/** Defaults seguros compartidos (política ausente / inválida). */
export const DEFAULT_PACK_LIMITS: PolicyLimits = {
  max_files: 80,
  max_diff_lines: 3000,
};

/** Resumen mínimo del PR que necesita el builder: shas de head/base. */
export interface ReviewPrSummary {
  headSha: string;
  baseSha: string;
  headRef: string;
  baseRef: string;
}

/** Cliente mínimo que consume el builder/tool/CLI (satisface `Client`). */
export interface ReviewPackClient {
  getPR(owner: string, repo: string, number: number): Promise<unknown>;
  getCommitStatus(owner: string, repo: string, ref: string): Promise<CombinedStatusResponse>;
  /** URL base de la API del cliente; si existe manda sobre `GITEA_BASE_URL`. */
  getBaseUrl?(): string;
}

/**
 * Port de la ruta de review remota (lo satisface `Client`): PR, snapshot de CI,
 * identidad del token y reviews del PR. Las tools de review se tipan contra este
 * port y reciben la instancia del composition root.
 */
export interface GiteaReviewPort extends ReviewPackClient {
  getAuthenticatedUser(): Promise<GiteaUser>;
  listPullReviews(owner: string, repo: string, number: number): Promise<PullReviewScan>;
}

/** Ejecuta un comando de evidencia y devuelve su resultado normalizado. */
export type CommandRunner = (
  bin: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
) => Promise<CommandEvidence>;

/** Opciones de `buildSpecsSection` (runner inyectable para tests). */
export interface BuildSpecsSectionOptions {
  runner?: CommandRunner;
  timeoutMs?: number;
  /** Entorno para resolver el binario `openspec`; sin él la sección queda `unavailable` (no se lee `process.env`). */
  env?: NodeJS.ProcessEnv;
}

/** Entradas del orquestador `buildReviewPack` (usa worktree aislado). */
export interface BuildReviewPackInput {
  /**
   * Entorno para resolver el binario `openspec` (`TECOLOTE_OPENSPEC_BIN`/PATH).
   * Lo inyecta el composition root; sin él la sección `specs` queda `unavailable`
   * en lugar de adivinar con `process.env` (F5 D2).
   */
  env?: NodeJS.ProcessEnv;
  /** Ruta local o URL remota del repositorio fuente. */
  source: string;
  /** Repositorio en formato `owner/repo`. */
  repo: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  /** Snapshot de CI ya resuelto (buildCiSnapshot / ciUnavailable). */
  ci: ReviewCi;
  /** Token git opcional para URLs remotas. */
  token?: string;
  /** Timeout por comando git/openspec, en ms. */
  timeoutMs?: number;
  /** Contexto compartido de worktrees por head (F5 D5); por defecto el del proceso. */
  context?: ReviewContextLike;
  /**
   * Ejecuta los analizadores/checks configurados dentro del worktree aislado.
   * Default `false`: sin `true` no se ejecuta ningún binario de analizador.
   */
  runChecks?: boolean;
  /** Runner inyectable para el proveedor de símbolos (tests); default: runner real. */
  symbolsRunner?: AnalyzerCommandRunner;
  /**
   * Versión del pack a construir (default `v1`; `v2` opt-in). Se propaga al
   * ensamblador: con `v2` el pack lleva `source_hash`/`evidence_hash` en lugar
   * de `pack_hash`.
   */
  packVersion?: PackVersion;
}

/** Entradas para ensamblar el pack dentro de un worktree ya creado (`headDir`). */
export interface BuildReviewPackFromWorktreeInput extends BuildReviewPackInput {
  /** Directorio del head ya montado por `withWorktree`. */
  headDir: string;
  /** Merge-base entre base y head (lo da `withWorktree`). */
  mergeBase: string;
}

/** Entradas de la función pura `assembleReviewPack` (sin git ni filesystem). */
export interface AssembleReviewPackInput {
  repo: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  mergeBase: string;
  changedFiles: ChangedFile[];
  specs: ReviewSpecs;
  ci: ReviewCi;
  /** Política cargada; con `packVersion: V2` debe ser `ReviewPolicyV2` (con `source_sha256`). */
  policy: ReviewPolicy | ReviewPolicyV2;
  /**
   * Hashes de contenido por archivo (v2): requeridos con `packVersion: V2`,
   * una entrada por cada archivo conservado tras el truncado.
   */
  contentHashes?: ChangedFileContentHashes[];
  /** Cobertura de adaptadores ya calculada (default `{ analyzers: [] }`). */
  coverage?: ReviewCoverage;
  /** Diagnósticos normalizados ya calculados (default `[]`). */
  diagnostics?: Diagnostic[];
  /** Sección `symbols` ya calculada por el proveedor configurado (opcional). */
  symbols?: ReviewSymbols;
  /** Versión del pack a ensamblar (default `v1`; `v2` opt-in). */
  packVersion?: PackVersion;
}

/** Opciones de `loadPolicyV2`: el crudo se lee del blob del head en git. */
export interface PolicyV2Options {
  /** Directorio del worktree/checkout (cwd de los comandos git). */
  headDir: string;
  /** SHA del head del que se lee el blob de `.tecolote.yaml`. */
  headSha: string;
  /** Timeout del comando git, en ms. */
  timeoutMs?: number;
}

/** Opciones de `computeChangedFileContentHashes` (worktree ya montado). */
export interface ChangedFileHashesOptions {
  /** Directorio del head ya montado (`headDir`). */
  headDir: string;
  /** SHA del head (lado `new`). */
  headSha: string;
  /** SHA del merge-base (lado `old`). */
  mergeBase: string;
  /** Paths relativos a hashear (los archivos conservados del pack). */
  paths: string[];
  /** Timeout por comando git, en ms. */
  timeoutMs?: number;
}

/**
 * Entradas de `computeSourceHash`: contenido declarativo del PR.
 * `changed_files`/`policy` son los v2 (hashes de contenido por archivo y
 * `policy.source_sha256`); `specs` lleva sólo `has_openspec` y `requirements`
 * (nada de lo observado); `limits` sólo `max_files` y `max_diff_lines`.
 */
export interface SourceHashInput {
  repo: string;
  pr_number: number;
  base_sha: string;
  head_sha: string;
  merge_base: string;
  changed_files: ChangedFileV2[];
  specs: Pick<ReviewSpecs, 'has_openspec' | 'requirements'>;
  policy: ReviewPolicyV2;
  limits: Pick<ReviewLimits, 'max_files' | 'max_diff_lines'>;
}

/**
 * Opciones de `computeReviewSourceHashFromWorktree`: calcula `source_hash` con
 * una ruta source-only (diff, policy v2, specs declarativo y hashes de
 * contenido), sin CI, CLI de openspec, analyzers ni símbolos. `headDir` es el
 * worktree ya montado por `withWorktree`.
 */
export interface ReviewSourceHashOptions {
  headDir: string;
  mergeBase: string;
  repo: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  timeoutMs?: number;
}

/** Resultado de `computeReviewSourceHashFromWorktree`. */
export interface ReviewSourceHashResult {
  source_hash: string;
}

/**
 * Entradas de `computeEvidenceHash`: lo observado (CI, specs, cobertura,
 * diagnósticos, truncado). `specs` lleva `status`/`validation`/`list` (el
 * `list` es opcional); `limits` sólo `truncated`/`omitted`.
 */
export interface EvidenceHashInput {
  source_hash: string;
  ci: ReviewCi;
  specs: Pick<ReviewSpecs, 'status' | 'validation' | 'list'>;
  coverage: ReviewCoverage;
  diagnostics: Diagnostic[];
  limits: Pick<ReviewLimits, 'truncated' | 'omitted'>;
}

/** Construye un ReviewPack completo (orquestador con worktree). */
export type ReviewPackBuilder = (input: BuildReviewPackInput) => Promise<ReviewPack | ReviewPackV2>;

/** Dependencias inyectables del CLI `review-pack`. */
export interface ReviewPackCliDeps {
  /** Fuente del repositorio (ruta local o URL). Si se omite, se deriva de baseUrl. */
  source?: string;
  /** Entorno para resolver `openspec`; lo inyecta `main` (composition root). */
  env?: NodeJS.ProcessEnv;
  baseUrl?: string;
  token?: string;
  client?: ReviewPackClient;
  builder?: ReviewPackBuilder;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

// ---------------------------------------------------------------------------
// Review JSON, validación, gate y renderer (change `deterministic-review`, F3).
// ---------------------------------------------------------------------------

/** Severidad de un finding. Cerrado: la gate depende de estos tres valores. */
export enum ReviewSeverity {
  Blocker = 'blocker',
  Important = 'important',
  Nit = 'nit',
}

/** Origen de un finding. Determina si exige `rule_id` y evidencia verificada. */
export enum FindingOrigin {
  Tool = 'tool',
  Policy = 'policy',
  Spec = 'spec',
  Ci = 'ci',
  Agent = 'agent',
}

/** Categoría de un finding (conjunto cerrado). */
export enum FindingCategory {
  Contract = 'contract',
  Correctness = 'correctness',
  Security = 'security',
  Architecture = 'architecture',
  Policy = 'policy',
  Spec = 'spec',
  Tests = 'tests',
  Docs = 'docs',
  Style = 'style',
  Performance = 'performance',
  Maintainability = 'maintainability',
  Bug = 'bug',
  Other = 'other',
}

/** Valor del veredicto. Nunca existe `approve`. */
export enum VerdictValue {
  ChangesRequired = 'changes_required',
  LooksGoodWithNotes = 'looks_good_with_notes',
  LooksGood = 'looks_good',
}

/** Evento de publicación derivado del veredicto. Nunca existe `approve`. */
export enum VerdictEvent {
  RequestChanges = 'request_changes',
  Comment = 'comment',
}

/** Versión del esquema de Review (`v1` por defecto; `v2` opt-in). */
export enum ReviewSchemaVersion {
  V1 = '1',
  V2 = '2',
}

/** Evidencia de un finding: cita verificable contra el head. */
export interface Evidence {
  /** Origen opcional de la evidencia (p. ej. nombre del adapter). */
  source?: string;
  path: string;
  line: number;
  end_line?: number;
  quote: string;
  content_sha256: string;
}

/** Un hallazgo de review con evidencia verificable. */
export interface Finding {
  id: string;
  severity: ReviewSeverity;
  category: FindingCategory;
  origin: FindingOrigin;
  path: string;
  start_line: number;
  summary: string;
  evidence: Evidence[];
  rule_id?: string;
  end_line?: number;
  impact?: string;
  fix?: string;
}

/** Veredicto calculado por la gate (autoritativo). */
export interface ReviewVerdict {
  value: VerdictValue;
  event: VerdictEvent;
  reasons: string[];
}

/** Veredicto declarado en el Review de entrada (`reasons` opcional). */
export interface ReviewVerdictInput {
  value: VerdictValue;
  event: VerdictEvent;
  reasons?: string[];
}

/** Review JSON de entrada (validado y normalizado por `validateReview`). */
export interface Review {
  schema_version: ReviewSchemaVersion;
  head_sha: string;
  pack_hash: string;
  findings: Finding[];
  verdict: ReviewVerdictInput;
  prompt_hash?: string;
  model?: string;
  summary?: string;
  verification?: string;
  architecture?: string;
  no_revisado?: string[];
}

/** Review validada: findings normalizados y veredicto calculado por la gate. */
export interface ValidatedReview extends Omit<Review, 'verdict'> {
  verdict: ReviewVerdict;
}

/** Un problema de validación: campo, mensaje y (opcional) finding id. */
export interface ValidationIssue {
  field: string;
  message: string;
  finding_id?: string;
}

/** Resultado de verificar una evidencia contra el head. */
export interface EvidenceValidation {
  finding_id: string;
  index: number;
  path: string;
  line: number;
  end_line?: number;
  valid: boolean;
  reason: string | null;
}

/** Registro de una degradación de severidad (blocker → important). */
export interface DowngradeRecord {
  finding_id: string;
  from: ReviewSeverity;
  to: ReviewSeverity;
  reason: string;
}

/** Reporte completo de `validateReview`. */
export interface ValidationReport {
  valid: boolean;
  errors: ValidationIssue[];
  review: AnyValidatedReview | null;
  findings: Finding[] | FindingV2[];
  evidence: EvidenceValidation[];
  downgrades: DowngradeRecord[];
  verdict: ReviewVerdict | null;
  event: VerdictEvent | null;
}

/**
 * Contexto del pack v2 que `validateReview` exige para validar un `Review` v2
 * (`schema_version: "2"`). Sin él la validación v2 es fail-closed: el caller
 * (tool o publicación) no tiene la identidad ni los diagnósticos del snapshot.
 */
export interface ReviewV2Context {
  /**
   * SHA del merge-base del snapshot; necesario para verificar evidencia
   * `side: 'old'` (sin él esa evidencia queda inválida con `missing-merge-base`).
   */
  mergeBase?: string;
  /** Diagnósticos del pack para la regla (2) de fingerprint. */
  diagnostics: Diagnostic[];
  /** `source_hash` real del pack v2 contra el que se contrasta `review.source_hash`. */
  expectedSourceHash?: string;
  /** `evidence_hash` real del pack v2 contra el que se contrasta `review.evidence_hash`. */
  expectedEvidenceHash?: string;
}

/** Opciones de `validateReview`. */
export interface ReviewValidationOptions {
  headDir: string;
  author: string;
  publisher: string;
  /** Head real contra el que se contrasta `review.head_sha` (si se conoce). */
  expectedHeadSha?: string;
  /** Hash canónico real contra el que se contrasta `review.pack_hash` (si se conoce). */
  expectedPackHash?: string;
  /** Contexto del pack v2; requerido para validar un `Review` v2. */
  v2?: ReviewV2Context;
  /**
   * Pack real contra el que se valida (v1 o v2). Si está, se aplica la regla
   * de acknowledgment de salud del pack (`computePackHealth`); sin él (p. ej.
   * `worktree_path`, validación local) la regla no se aplica.
   */
  pack?: ReviewPack | ReviewPackV2;
}

/** Comentario inline derivado de un finding (o grupo de findings v2). */
export interface InlineComment {
  path: string;
  line: number;
  body: string;
  /**
   * Lado del diff al que ancla el comentario; sólo se emite en `Review` v2
   * (un v1 no tiene `side` y su salida queda byte-idéntica).
   */
  side?: EvidenceSide;
}

/** Resultado de `renderReview`. */
export interface RenderResult {
  body: string;
  inline_comments: InlineComment[];
}

/** Opciones de renderizado: base URL de los sellos (por defecto, tag de release del repo canónico). */
export interface RenderReviewOptions {
  sealBaseUrl?: string;
  /** Archivos cambiados del diff (sólo v2): filtran los inline fuera del diff. */
  changedFiles?: ChangedFile[] | ChangedFileV2[];
  /**
   * Validaciones de evidencia del reporte (sólo v2): el lado de un finding para
   * el filtro de diff se deriva de su evidencia ancla **válida**.
   */
  evidenceValidations?: EvidenceValidation[];
}

/** Nombres cerrados de los SVG de sello: el renderer sólo puede referenciar estos assets. */
export enum ReviewSealAsset {
  LooksGood = 'seal-looks-good.svg',
  LooksGoodWithNotes = 'seal-looks-good-with-notes.svg',
  ChangesRequired = 'seal-changes-required.svg',
}

/** Sello de estado del review: asset SVG tipado (`assets/`) y texto alternativo Markdown. */
export interface ReviewSeal {
  asset: ReviewSealAsset;
  alt: string;
}

// ---------------------------------------------------------------------------
// Caché de review por evidencia y gate de publicación (change F3-B).
// ---------------------------------------------------------------------------

/** Clave del caché de review: los 6 campos participan en el lookup. */
export interface ReviewCacheKey {
  owner: string;
  repo: string;
  head_sha: string;
  /** Identidad de fuente: `pack_hash` en v1, `source_hash` en v2 (D7). */
  source_hash: string;
  prompt_hash: string;
  model_id: string;
}

/** Entrada almacenada: review validada + Markdown renderizado. */
export interface ReviewCacheEntry {
  schema_version: string;
  review: AnyValidatedReview;
  rendered: RenderResult;
  /** `evidence_hash` de la entrada v2 (`null` en v1): reporta `evidence_changed`. */
  evidence_hash?: string | null;
  /** Validaciones de evidencia del review cacheado: el hit no revalida y el render las necesita para el lado del inline v2. */
  evidence?: EvidenceValidation[];
  /** Degradaciones aplicadas en la validación cacheada (se devuelven tal cual en el hit). */
  downgrades?: DowngradeRecord[];
}

/** Resultado de un lookup en el caché. */
export interface ReviewCacheLookup {
  hit: boolean;
  entry: ReviewCacheEntry | null;
  reason: string | null;
}

/** Opciones de `get` del caché. */
export interface ReviewCacheGetOptions {
  force?: boolean;
  /** `schema_version` esperado del review (default v1); otra entrada es miss. */
  schema_version?: string;
}

/** Identidad de fuente de una entrada de caché (sin prompt/model): índice para resolver claves. */
export interface ReviewCacheSource {
  owner: string;
  repo: string;
  head_sha: string;
  /** Identidad de fuente: `pack_hash` v1 o `source_hash` v2. */
  source_hash: string;
}

/** Cabeza de PR para indexar la caché sin construir el pack (F6 review 376 F-1). */
export interface ReviewCacheHeadSource {
  owner: string;
  repo: string;
  head_sha: string;
}

/** Caché de reviews validados por evidencia (factory, sin clases). */
export interface ReviewCache {
  get(key: ReviewCacheKey, options?: ReviewCacheGetOptions): ReviewCacheLookup;
  set(key: ReviewCacheKey, entry: ReviewCacheEntry): void;
  clear(): void;
  /** Claves registradas para una identidad de fuente (para resolver `prompt_hash`/`model_id` omitidos). */
  keysForSource(source: ReviewCacheSource): ReviewCacheKey[];
  /** Claves registradas para un head de PR (lookup sin reconstruir el pack). */
  keysForHead(source: ReviewCacheHeadSource): ReviewCacheKey[];
}

/** Cliente mínimo para publicar una review (satisface `Client.submitReview`). */
export interface ReviewPublisherClient {
  submitReview(options: SubmitReviewOptions): Promise<SubmitReviewResult>;
}

/** Opciones de `publishReview`. */
export interface PublishReviewOptions {
  owner: string;
  repo: string;
  number: number;
  review: unknown;
  headDir: string;
  author: string;
  publisher: string;
  requestedEvent?: string;
  commit_id?: string;
  /** Head real opcional para contrastar `review.head_sha` antes de publicar. */
  expectedHeadSha?: string;
  /** Hash canónico opcional para contrastar `review.pack_hash` antes de publicar. */
  expectedPackHash?: string;
  /** Contexto del pack v2: validar un `Review` v2 lo exige (fail-closed si falta). */
  v2?: ReviewV2Context;
  /** Pack real del head (v1 o v2): habilita la regla de salud del pack al validar. */
  pack?: ReviewPack | ReviewPackV2;
  /** Archivos cambiados del pack (v2): el render filtra los inline fuera del diff. */
  changedFiles?: ChangedFile[] | ChangedFileV2[];
  /** Sufijo añadido al body publicado (p. ej. el marcador de idempotencia). */
  bodySuffix?: string;
  /** Base URL opcional de los sellos (por defecto, la del tag de release). */
  sealBaseUrl?: string;
}

/** Review validada y renderizada lista para el POST (paso `prepare` de publish.ts). */
export interface PreparedPublication {
  validation: ValidationReport;
  event: VerdictEvent;
  reviewEvent: import('./client.types.js').ReviewEvent;
  rendered: RenderResult;
  reviewHeadSha: string;
}

/** Dependencias inyectables de `publishReview` (tests); por defecto, las reales. */
export interface PublishReviewDeps {
  validate?: typeof import('../review/validate.js').validateReview;
  render?: typeof import('../review/render.js').renderReview;
}

/** Resultado de `publishReview`. */
export interface PublishReviewResult {
  submitted: boolean;
  validation: ValidationReport;
  event?: VerdictEvent;
  body?: string;
  inline_comments?: InlineComment[];
  result?: SubmitReviewResult;
}

// ---------------------------------------------------------------------------
// Tipos v2 opt-in (change `version-review-evidence`, F2).
// ---------------------------------------------------------------------------

/** Archivo cambiado v2: agrega hashes de contenido del head y del merge-base. */
export interface ChangedFileV2 extends ChangedFile {
  /** SHA-256 del blob en el head (`null` si el archivo fue borrado). */
  head_content_sha256: string | null;
  /** SHA-256 del blob en el merge-base (`null` si el archivo es nuevo). */
  merge_base_content_sha256: string | null;
}

/** Hashes de contenido de un archivo antes de ensamblar el pack v2. */
export interface ChangedFileContentHashes {
  path: string;
  head_content_sha256: string | null;
  merge_base_content_sha256: string | null;
}

/** Política v2: agrega el hash del archivo de política. */
export interface ReviewPolicyV2 extends ReviewPolicy {
  source_sha256: string | null;
}

/**
 * ReviewPack v2: reemplaza `pack_hash` por `source_hash`/`evidence_hash`
 * y usa archivos y política v2.
 */
export interface ReviewPackV2
  extends Omit<ReviewPackPayload, 'pack_version' | 'changed_files' | 'policy'> {
  pack_version: PackVersion.V2;
  changed_files: ChangedFileV2[];
  policy: ReviewPolicyV2;
  source_hash: string;
  evidence_hash: string;
}

/** Evidencia v2: exige indicar el lado del diff (`new` u `old`). */
export interface EvidenceV2 extends Evidence {
  side: 'new' | 'old';
}

/** Finding v2: usa evidencia v2 y permite una huella de diagnóstico. */
export interface FindingV2 extends Omit<Finding, 'evidence'> {
  evidence: EvidenceV2[];
  diagnostic_fingerprint?: string;
}

/**
 * Review v2: sin `verdict` ni `pack_hash`; identifica el pack por
 * `source_hash`/`evidence_hash` y usa findings v2.
 */
export interface ReviewV2
  extends Omit<Review, 'schema_version' | 'pack_hash' | 'verdict' | 'findings'> {
  schema_version: ReviewSchemaVersion.V2;
  source_hash: string;
  evidence_hash: string;
  findings: FindingV2[];
}

/** Review v2 validada: findings v2 (con degradaciones) y veredicto de la gate. */
export interface ValidatedReviewV2 extends Omit<ReviewV2, 'findings'> {
  findings: FindingV2[];
  verdict: ReviewVerdict;
}

/** Review validada de cualquier versión (v1 o v2). */
export type AnyValidatedReview = ValidatedReview | ValidatedReviewV2;

// ---------------------------------------------------------------------------
// Publicación validada (change `expose-validated-publication`, F3).
// ---------------------------------------------------------------------------

/** Estado de una publicación validada. */
export enum PublicationStatus {
  Submitted = 'submitted',
  AlreadyPublished = 'already_published',
  Unknown = 'unknown',
  StaleHead = 'stale_head',
}

/** Estado de una entrada de la tienda de publicaciones (D5). */
export enum PublicationEntryState {
  Ready = 'ready',
  Submitting = 'submitting',
  Submitted = 'submitted',
  Unknown = 'unknown',
}

/** Entrada de la tienda de publicaciones, por clave de idempotencia. */
export interface PublicationEntry {
  state: PublicationEntryState;
  review_id?: number;
  gitea_state?: string;
  reason?: string;
}

/** Tienda de publicaciones (inyectable; en F3 es un `Map` en proceso). */
export interface PublicationStore {
  get(key: string): PublicationEntry | undefined;
  begin(key: string): void;
  complete(key: string, result: { review_id: number; state?: string }): void;
  markUnknown(key: string, reason: string): void;
  markReady(key: string): void;
}

/** Opciones de la tienda durable de publicaciones (F6 D1). */
export interface DurablePublicationStoreOptions {
  /** Ruta del archivo JSON de estados; se crea (con su directorio) en la primera mutación. */
  filePath: string;
}

/** Resultado de reconciliar una publicación `unknown` contra Gitea (D5). */
export type ReconcileOutcome =
  | { status: 'found'; review_id: number; state?: string }
  | { status: 'absent' }
  | { status: 'error'; reason: string };

/** Entrada del pipeline de publicación validada. */
export interface ReviewPipelineInput {
  owner: string;
  repo: string;
  number: number;
  review: unknown;
  runChecks?: boolean;
  /** Salta la idempotencia y la caché: publica una review nueva (D6). */
  force?: boolean;
}

/** Cliente mínimo que necesita el pipeline (lo satisface `Client`). */
export interface ReviewPipelineClient extends ReviewPublisherClient, GiteaReviewPort {}

/** Dependencias inyectables del pipeline (tests); por defecto, las reales. */
export interface ReviewPipelineDeps {
  client: ReviewPipelineClient;
  withWorktree?: WithWorktree;
  /** Contexto compartido de worktrees por head (F5 D5); inyectable en tests. */
  reviewContext?: ReviewContextLike;
  buildPack?: typeof import('../review/pack.js').buildReviewPackFromWorktree;
  prepare?: typeof import('../review/publish.js').preparePublication;
  /** Tienda de idempotencia; por defecto, una en proceso compartida. */
  store?: PublicationStore;
  /** Caché de reviews validadas; por defecto, una en proceso compartida. */
  cache?: ReviewCache;
  /** Token para clonar; el composition root lo inyecta (la ruta no lee `process.env`). */
  getToken?: () => string | undefined;
  /** Entorno para resolver `openspec`; lo inyecta el composition root. */
  env?: NodeJS.ProcessEnv;
  /** URL base de respaldo cuando el port no expone `getBaseUrl()`. */
  baseUrl?: string;
  sealBaseUrl?: string;
}

/** Resultado del pipeline de publicación validada. */
export interface PublicationResult {
  status: PublicationStatus;
  review_id?: number;
  state?: string;
  event?: VerdictEvent;
  verdict?: VerdictValue;
  idempotency_key?: string;
  source_hash?: string;
  evidence_hash?: string;
  reasons: string[];
  validation?: ValidationReport;
}

/** Firma de `withWorktree` (inyectable en tests). */
export type WithWorktree = typeof import('../review/worktree.js').withWorktree;

/** Opciones para adquirir un worktree compartido del `ReviewContext` (F5 D5). */
export interface ReviewContextAcquireOptions {
  owner: string;
  repo: string;
  headSha: string;
  /** Opciones completas del worktree (source, baseSha, headSha, token, prNumber…). */
  worktree: WorktreeOptions;
}

/** Derecho de uso temporal sobre un worktree del contexto. */
export interface ReviewLease {
  readonly worktree: WorktreeContext;
  /** Idempotente: libera el lease; el último liberado limpia el worktree. */
  dispose(): Promise<void>;
}

/** Contrato mínimo del contexto de worktrees (inyectable en tools/pipeline). */
export interface ReviewContextLike {
  acquire(options: ReviewContextAcquireOptions): Promise<ReviewLease>;
}

// ---------------------------------------------------------------------------
// Evidencia acotada de `get_review_evidence` (change `version-review-evidence`).
// ---------------------------------------------------------------------------

/** Lado del snapshot consultado: `new` = head, `old` = merge-base. */
export type EvidenceSide = EvidenceV2['side'];

/** Request de evidencia tal como llega a la tool (sin normalizar). */
export interface EvidenceRequest {
  path: string;
  line: number;
  end_line?: number;
  side?: EvidenceSide;
}

/** Request normalizado (side default 'new', end_line default line). */
export interface ResolvedEvidenceRequest {
  path: string;
  side: EvidenceSide;
  line: number;
  end_line: number;
}

/** Entrada de evidencia devuelta por get_review_evidence. */
export interface EvidenceEntry {
  path: string;
  side: EvidenceSide;
  line: number;
  end_line: number;
  quote: string;
  content_sha256: string;
}

/** Payload de get_review_evidence. */
export interface ReviewEvidencePayload {
  head_sha: string;
  merge_base: string;
  source_hash: string;
  evidence: EvidenceEntry[];
}