import type { PrState } from './pr.types.js';

/** Client configuration options */
export interface ClientOptions {
  /** Gitea base URL (reads from GITEA_BASE_URL env var by default) */
  baseUrl?: string;
  /** Gitea API token (reads from GITEA_TOKEN env var by default) */
  token?: string;
  /** Request timeout in milliseconds (default: 30000) */
  timeoutMs?: number;
  /** Base delay between retries in milliseconds (default: 1000) */
  retryDelayMs?: number;
  /** Maximum number of retry attempts (default: 3) */
  maxAttempts?: number;
}

/** Usuario autenticado que devuelve `GET /user` (identidad del token). */
export interface GiteaUser {
  login: string;
}

/** Events accepted by the submit_review tool */
export enum ReviewEvent {
  Approve = 'approve',
  RequestChanges = 'request_changes',
  Comment = 'comment',
}

/** Review states returned by Gitea API */
export enum ReviewState {
  Approved = 'APPROVED',
  RequestChanges = 'REQUEST_CHANGES',
  Comment = 'COMMENT',
  Pending = 'PENDING',
}

/** A single inline comment within a review */
export interface ReviewComment {
  /** File path relative to repo root */
  path: string;
  /** Comment body text */
  body: string;
  /** Line number in the new version of the file (sent as `new_position`) */
  line?: number;
  /** Line number in the old version of the file (`old_position` — left side of diff) */
  old_line?: number;
  /** Commit SHA to associate the comment with */
  commit_id?: string;
}

/** Options for submitReview */
export interface SubmitReviewOptions {
  owner: string;
  repo: string;
  number: number;
  event: ReviewEvent;
  /** Summary body for the review (required for request_changes, optional otherwise) */
  body?: string;
  /** Inline code comments to include in the review */
  comments?: ReviewComment[];
  /** Commit SHA of the head branch (auto-resolved by Gitea if omitted) */
  commit_id?: string;
  /**
   * Reintentos del transporte en 429/5xx (default `true`, hasta `maxAttempts`).
   * `false` ⇒ un solo intento: la publicación validada lo usa porque un POST
   * de review no es idempotente del lado del servidor (spec review-publication).
   */
  retry?: boolean;
}

/** Result from submitReview */
export interface SubmitReviewResult {
  id: number;
  state: ReviewState;
  html_url: string;
}

/**
 * Result of creating an inline comment through the deprecated client helper.
 * `comment_id` is resolved with one follow-up read of the review's comments and
 * is `null` (with a `warning`) when it cannot be matched unambiguously.
 */
export interface InlineCommentResult {
  review_id: number;
  comment_id: number | null;
  warning?: string;
}

/** Internal type for Gitea API review comment payload (mapped field names) */
export interface GiteaReviewComment {
  path: string;
  body: string;
  /** New side of the diff (`new_position` in Gitea's CreatePullReviewComment) */
  new_position?: number;
  /** Old side of the diff (`old_position` in Gitea's CreatePullReviewComment) */
  old_position?: number;
  commit_id?: string;
}

/** Mutable fields accepted by updatePR; omitted fields are left unchanged */
export interface UpdatePrFields {
  title?: string;
  /** Empty string clears the description */
  body?: string;
  state?: PrState;
}

/** Result from updatePR (Gitea's html_url is exposed as-is) */
export interface UpdatePrResponse {
  number: number;
  title: string;
  state: PrState;
  html_url: string;
}

/** Usuario tal como lo devuelve Gitea dentro de un comentario de review */
export interface GiteaUserSummary {
  login: string;
}

/**
 * Comentario de review (anclado a una línea del diff) tal como lo devuelve
 * Gitea. `resolver` viene `null` mientras el hilo está abierto; `position` es
 * la línea del lado nuevo del diff y llega `null` en comentarios *outdated* o
 * sobre la línea vieja.
 */
export interface PullReviewCommentResponse {
  id: number;
  body: string;
  path: string;
  position: number | null;
  original_position: number | null;
  resolver: GiteaUserSummary | null;
  user: GiteaUserSummary | null;
  pull_request_review_id: number;
  created_at: string;
  html_url: string;
}

/**
 * Review tal como aparece en `GET /pulls/{index}/reviews`: trae el conteo de
 * comentarios, no los comentarios (hay que pedirlos por review).
 */
export interface PullReviewSummary {
  id: number;
  comments_count: number;
}

/** Entrada del listado de reviews usada por la reconciliación (body + estado). */
export interface PullReviewListEntry {
  id: number;
  body?: string | null;
  state?: string;
}

/**
 * Resultado de `listPullReviews`: entradas leídas y si la lectura se cortó en
 * el tope de páginas con la última llena (`truncated` ⇒ la ausencia de un
 * marcador no es confirmable).
 */
export interface PullReviewScan {
  entries: PullReviewListEntry[];
  truncated: boolean;
}

/** A single check within a combined commit status. */
export interface CommitStatusResponse {
  context: string;
  status: string;
  description: string;
  target_url: string;
}

/** Combined CI status returned by Gitea for a commit ref. */
export interface CombinedStatusResponse {
  sha: string;
  state: string;
  total_count: number;
  statuses: CommitStatusResponse[] | null;
}
