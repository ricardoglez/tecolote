import {
  AuthError,
  NotFoundError,
  PermissionError,
  RateLimitError,
  ServerError,
  TimeoutError,
  UnprocessableError,
  ValidationError,
} from './errors.js';
import { MAX_LIMIT, MAX_PAGE, RECONCILE_MAX_PAGES } from './pagination.js';
import { PaginationCursor } from './types/pagination.types.js';
import { ClientOptions, ReviewEvent, ReviewState, type CombinedStatusResponse, type GiteaReviewComment, type GiteaUser, type InlineCommentResult, type PullReviewCommentResponse, type PullReviewListEntry, type PullReviewScan, type PullReviewSummary, type SubmitReviewOptions, type SubmitReviewResult, type UpdatePrFields, type UpdatePrResponse } from './types/client.types.js';

/** Métodos HTTP que usa el cliente: la política de retry distingue lecturas de mutaciones. */
type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** `AbortSignal.timeout()` rechaza con un DOMException llamado así. */
function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'TimeoutError'
  );
}

/** Helper to safely read a response body for error messages */
async function tryReadBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const json = JSON.parse(text);
    return json.message ?? text;
  } catch {
    return '(could not read response body)';
  }
}

/**
 * Mapea `items` con un máximo de `concurrency` promesas en vuelo, preservando
 * el orden. Se usa para acotar el fan-out de `reviews/{id}/comments`.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        break;
      }
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export class Client {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly maxAttempts: number;

  constructor(options: ClientOptions = {}) {
    const baseUrl = options.baseUrl ?? process.env.GITEA_BASE_URL;
    const token = options.token ?? process.env.GITEA_TOKEN;

    if (!baseUrl) {
      throw new Error('Missing GITEA_BASE_URL environment variable');
    }
    if (!token) {
      throw new Error('Missing GITEA_TOKEN environment variable');
    }

    this.baseUrl = this.normalizeBaseUrl(baseUrl);
    this.token = token;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.retryDelayMs = options.retryDelayMs ?? 100;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  }

  private normalizeBaseUrl(url: string): string {
    const trimmed = url.trim().replace(/\/$/, '');
    if (trimmed.endsWith('/api/v1')) {
      return trimmed;
    }
    return `${trimmed}/api/v1`;
  }

  /** URL base de la API con la que se construyó este cliente (p. ej. `http://host/api/v1`). */
  getBaseUrl(): string {
    return this.baseUrl;
  }

  private buildUrl(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private headers(): Headers {
    return new Headers({
      Accept: 'application/json',
      Authorization: `token ${this.token}`,
    });
  }

  private async sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private parseRetryAfterSeconds(response: Response): number {
    const header = response.headers.get('retry-after');
    if (header) {
      const seconds = parseInt(header, 10);
      if (Number.isFinite(seconds) && seconds > 0) {
        return seconds;
      }
    }
    return 0;
  }

  private async request(
    method: HttpMethod,
    path: string,
    body?: unknown,
    acceptType: 'json' | 'text' = 'json',
    retry = true,
  ): Promise<Response> {
    const url = this.buildUrl(path);
    const headers = this.headers();
    const payload = body ? JSON.stringify(body) : undefined;
    if (payload) {
      headers.set('Content-Type', 'application/json');
    }

    const attempts = retry ? this.maxAttempts : 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const signal = AbortSignal.timeout(this.timeoutMs);
      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers,
          body: payload,
          signal,
        });
      } catch (error) {
        // Un timeout no se reintenta: ya esperamos timeoutMs completos y reintentar
        // sólo triplica la espera. Cualquier otro fallo de red sube tal cual.
        if (isTimeoutError(error)) {
          throw new TimeoutError(url, Math.round(this.timeoutMs / 1000));
        }
        throw error;
      }

      if (response.ok) {
        return response;
      }

      // 429 (rate limit) se reintenta en cualquier método; 5xx sólo en lecturas
      // (`GET`): un POST/PATCH que devolvió 5xx pudo haberse aplicado y no se reenvía
      // a ciegas (F5 D3; el estado `unknown` de la publicación validada reconcilia).
      const retryable = response.status === 429 || (method === 'GET' && response.status >= 500);
      if (retryable && attempt < attempts) {
        const retryAfter = this.parseRetryAfterSeconds(response);
        const delay =
          retryAfter > 0
            ? retryAfter * 1000
            : this.retryDelayMs * Math.pow(2, attempt - 1);
        await this.sleep(delay);
        continue;
      }

      await this.throwFor(response);
    }

    throw new Error('Request exhausted all retries');
  }

  private async throwFor(response: Response): Promise<never> {
    if (response.status === 401) {
      throw new AuthError('Invalid or expired Gitea token');
    }
    if (response.status === 403) {
      // Un 403 no es un token vencido: es un token válido al que le falta un permiso o un scope.
      // Gitea manda la razón en el cuerpo ("token does not have ... required=[write:issue]"), y esa
      // razón es la que sirve; decir "token inválido" manda a buscar el problema equivocado.
      throw new PermissionError(await tryReadBody(response));
    }
    if (response.status === 404) {
      throw new NotFoundError(response.url);
    }
    if (response.status === 422) {
      const body = await tryReadBody(response);
      throw new UnprocessableError(body);
    }
    if (response.status === 429) {
      const retryAfter = this.parseRetryAfterSeconds(response);
      throw new RateLimitError(retryAfter);
    }
    if (response.status >= 500) {
      throw new ServerError(response.status, response.statusText);
    }
    const body = await tryReadBody(response);
    throw new Error(`Unhandled Gitea error (${response.status}): ${body}`);
  }

  async get(path: string): Promise<unknown> {
    const response = await this.request('GET', path);
    return response.json();
  }

  async getText(path: string): Promise<string> {
    const response = await this.request('GET', path, undefined, 'text');
    return response.text();
  }

  async post(path: string, body: unknown): Promise<unknown> {
    const response = await this.request('POST', path, body);
    return response.json();
  }

  /**
   * Gitea responde 204 sin cuerpo en resolve/unresolve: parsear JSON aquí
   * reventaría con un cuerpo vacío, así que sólo se comprueba el status (un
   * error ya lo lanzó `request`).
   */
  private async postNoContent(path: string): Promise<void> {
    await this.request('POST', path);
  }

  /**
   * POST sin reintentos automáticos, opt-in con `retry: false` en
   * `submitReview`: la publicación validada lo pide porque un POST de review no
   * es idempotente del lado del servidor y un 5xx/429/timeout debe subir como
   * fallo ambiguo (`unknown`) en vez de reenviarse y duplicar la review
   * (spec review-publication, D5/ARQ-8). El resto de `submitReview` (primitiva
   * `submit_review`) sigue con los reintentos del spec pr-management.
   */
  private async postNoRetry(path: string, body: unknown): Promise<unknown> {
    const response = await this.request('POST', path, body, 'json', false);
    return response.json();
  }

  /** Cierra el hilo de un comentario de review (anclado a una línea del diff). */
  async resolveReviewComment(owner: string, repo: string, commentId: number): Promise<void> {
    await this.postNoContent(`${this.encodePath(owner, repo)}/pulls/comments/${commentId}/resolve`);
  }

  /** Reabre un hilo de review previamente resuelto. */
  async unresolveReviewComment(owner: string, repo: string, commentId: number): Promise<void> {
    await this.postNoContent(`${this.encodePath(owner, repo)}/pulls/comments/${commentId}/unresolve`);
  }

  /**
   * Lista los hilos de review de un PR.
   *
   * El listado de reviews trae `comments_count`, no los comentarios, así que sin
   * `reviewId` hay que pedir los de cada review que tenga alguno. El listado de
   * reviews se pagina con `page`/`limit` hasta la última página o `MAX_PAGE`
   * (Gitea topa en `MAX_LIMIT` por página) y el fan-out de comentarios va con
   * concurrencia acotada (máximo 4 en vuelo). Con `reviewId` es una sola
   * petición y no se toca `/reviews`. El tope `MAX_PAGE` trunca en silencio: no
   * hay cursor de continuación (un PR normal sale entero en una llamada).
   */
  async listReviewComments(
    owner: string,
    repo: string,
    number: number,
    reviewId?: number,
  ): Promise<PullReviewCommentResponse[]> {
    const base = `${this.encodePath(owner, repo)}/pulls/${number}`;

    if (reviewId !== undefined) {
      return (await this.get(
        `${base}/reviews/${reviewId}/comments`,
      )) as PullReviewCommentResponse[];
    }

    const reviews: PullReviewSummary[] = [];
    let currentPage = 1;
    while (true) {
      const batch = (await this.get(
        `${base}/reviews?page=${currentPage}&limit=${MAX_LIMIT}`,
      )) as PullReviewSummary[];
      reviews.push(...batch);
      if (batch.length < MAX_LIMIT || currentPage >= MAX_PAGE) {
        break;
      }
      currentPage += 1;
    }

    const withComments = reviews.filter((review) => review.comments_count > 0);

    const threads = await mapWithConcurrency(withComments, 4, async (review) =>
      (await this.get(`${base}/reviews/${review.id}/comments`)) as PullReviewCommentResponse[],
    );

    return threads.flat();
  }

  /**
   * Responde dentro de un hilo de review. La respuesta queda anclada a la misma
   * línea que el comentario padre (`POST /pulls/{index}/comments/{id}/replies`).
   */
  async replyReviewComment(
    owner: string,
    repo: string,
    number: number,
    commentId: number,
    body: string,
  ): Promise<PullReviewCommentResponse> {
    return (await this.post(
      `${this.encodePath(owner, repo)}/pulls/${number}/comments/${commentId}/replies`,
      { body },
    )) as PullReviewCommentResponse;
  }

  private async patch(path: string, body: unknown): Promise<unknown> {
    const response = await this.request('PATCH', path, body);
    return response.json();
  }

  private encodePath(owner: string, repo: string): string {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  async listPRs(owner: string, repo: string, state?: string, cursor?: PaginationCursor): Promise<unknown> {
    const page = cursor?.page ?? 1;
    const limit = cursor?.limit ?? 30;
    const path = `${this.encodePath(owner, repo)}/pulls?state=${state ?? 'open'}&page=${page}&limit=${limit}`;
    return this.get(path);
  }

  /** Usuario autenticado del token (`GET /user`): identidad real del publicador. */
  async getAuthenticatedUser(): Promise<GiteaUser> {
    const user = (await this.get('/user')) as Partial<GiteaUser> | null;
    if (!user || typeof user.login !== 'string' || user.login.length === 0) {
      throw new Error('Gitea /user did not return a login for the token');
    }
    return { login: user.login };
  }

  async getPR(owner: string, repo: string, number: number): Promise<unknown> {
    return this.get(`${this.encodePath(owner, repo)}/pulls/${number}`);
  }

  /**
   * Lista los reviews publicados de un PR (body + estado) para la
   * reconciliación de publicaciones `unknown`. Pagina con `page`/`limit`
   * acotado a `RECONCILE_MAX_PAGES` páginas; devuelve `truncated: true` si el
   * tope se alcanzó con la última página llena (la ausencia de un marcador ya
   * NO se puede confirmar).
   */
  async listPullReviews(
    owner: string,
    repo: string,
    number: number,
    maxPages: number = RECONCILE_MAX_PAGES,
  ): Promise<PullReviewScan> {
    const base = `${this.encodePath(owner, repo)}/pulls/${number}/reviews`;
    const entries: PullReviewListEntry[] = [];
    const cap = Math.max(1, Math.min(maxPages, MAX_PAGE));
    let truncated = false;
    for (let page = 1; page <= cap; page += 1) {
      const batch = (await this.get(`${base}?page=${page}&limit=${MAX_LIMIT}`)) as
        | PullReviewListEntry[]
        | null;
      if (Array.isArray(batch)) {
        entries.push(...batch);
      }
      if (!Array.isArray(batch) || batch.length < MAX_LIMIT) {
        truncated = false;
        break;
      }
      truncated = page === cap;
    }
    return { entries, truncated };
  }

  async getPRDiff(owner: string, repo: string, number: number): Promise<string> {
    return this.getText(`${this.encodePath(owner, repo)}/pulls/${number}.diff`);
  }

  async getCommitStatus(owner: string, repo: string, ref: string): Promise<CombinedStatusResponse> {
    return (await this.get(
      `${this.encodePath(owner, repo)}/commits/${encodeURIComponent(ref)}/status`,
    )) as CombinedStatusResponse;
  }

  async createPR(
    owner: string,
    repo: string,
    title: string,
    head: string,
    base: string,
    body?: string,
  ): Promise<{ number: number; url: string }> {
    if (!title || !head || !base) {
      throw new ValidationError('title, head, and base are required');
    }
    const payload: Record<string, string> = { title, head, base };
    if (body) {
      payload.body = body;
    }
    const response = (await this.post(`${this.encodePath(owner, repo)}/pulls`, payload)) as {
      number: number;
      html_url: string;
    };
    return { number: response.number, url: response.html_url };
  }

  async updatePR(
    owner: string,
    repo: string,
    number: number,
    fields: UpdatePrFields,
  ): Promise<UpdatePrResponse> {
    const payload: UpdatePrFields = {};
    if (fields.title !== undefined) {
      payload.title = fields.title;
    }
    if (fields.body !== undefined) {
      payload.body = fields.body;
    }
    if (fields.state !== undefined) {
      payload.state = fields.state;
    }

    if (Object.keys(payload).length === 0) {
      throw new ValidationError('at least one of title, body, or state is required');
    }

    const response = (await this.patch(
      `${this.encodePath(owner, repo)}/pulls/${number}`,
      payload,
    )) as UpdatePrResponse;

    return {
      number: response.number,
      title: response.title,
      state: response.state,
      html_url: response.html_url,
    };
  }

  async commentPR(owner: string, repo: string, number: number, body: string): Promise<{ id: number; url: string }> {
    const response = (await this.post(`${this.encodePath(owner, repo)}/issues/${number}/comments`, {
      body,
    })) as { id: number; html_url: string };
    return { id: response.id, url: response.html_url };
  }

  /**
   * Submit a pull request review with optional inline comments.
   */
  async submitReview(opts: SubmitReviewOptions): Promise<SubmitReviewResult> {
    const eventMap: Record<ReviewEvent, string> = {
      [ReviewEvent.Approve]: 'APPROVED',
      [ReviewEvent.RequestChanges]: 'REQUEST_CHANGES',
      [ReviewEvent.Comment]: 'COMMENT',
    };

    const payload: Record<string, unknown> = {
      event: eventMap[opts.event],
    };

    if (opts.body) {
      payload.body = opts.body;
    }
    if (opts.commit_id) {
      payload.commit_id = opts.commit_id;
    }
    if (opts.comments && opts.comments.length > 0) {
      payload.comments = opts.comments.map<GiteaReviewComment>((c) => ({
        path: c.path,
        body: c.body,
        ...(c.line !== undefined && { new_position: c.line }),
        ...(c.old_line !== undefined && { old_position: c.old_line }),
        ...(c.commit_id && { commit_id: c.commit_id }),
      }));
    }

    const path = `${this.encodePath(opts.owner, opts.repo)}/pulls/${opts.number}/reviews`;
    const response = (await (opts.retry === false
      ? this.postNoRetry(path, payload)
      : this.post(path, payload))) as SubmitReviewResult;

    return response;
  }

  /**
   * @deprecated Use submitReview({ event: ReviewEvent.Approve }) instead.
   */
  async approvePR(owner: string, repo: string, number: number): Promise<{ state: ReviewState }> {
    const result = await this.submitReview({ owner, repo, number, event: ReviewEvent.Approve });
    return { state: result.state };
  }

  /**
   * @deprecated Use submitReview({ event: ReviewEvent.RequestChanges, body }) instead.
   */
  async rejectPR(owner: string, repo: string, number: number, body?: string): Promise<{ state: ReviewState }> {
    const result = await this.submitReview({ owner, repo, number, event: ReviewEvent.RequestChanges, body });
    return { state: result.state };
  }

  /**
   * @deprecated Use submitReview() with comments[] instead.
   */
  async inlineComment(
    owner: string,
    repo: string,
    number: number,
    body: string,
    path: string,
    line: number,
  ): Promise<InlineCommentResult> {
    const result = await this.submitReview({
      owner,
      repo,
      number,
      event: ReviewEvent.Comment,
      comments: [{ path, body, line }],
    });

    const reviewId = result.id;
    let comments: PullReviewCommentResponse[];
    try {
      comments = (await this.get(
        `${this.encodePath(owner, repo)}/pulls/${number}/reviews/${reviewId}/comments`,
      )) as PullReviewCommentResponse[];
    } catch (error) {
      // La review y su comentario YA quedaron creados en Gitea: no se reporta
      // error para no invitar a un reintento que duplicaría la review. La causa
      // se conserva en el warning para poder diagnosticar sin trazas.
      const detail = error instanceof Error ? error.message : String(error);
      return {
        review_id: reviewId,
        comment_id: null,
        warning: `La review se creó, pero no se pudieron releer sus comentarios (${detail}); comment_id queda en null.`,
      };
    }

    const matches = comments.filter((comment) => comment.path === path && comment.body === body);
    if (matches.length === 1) {
      return { review_id: reviewId, comment_id: matches[0].id };
    }

    return {
      review_id: reviewId,
      comment_id: null,
      warning: 'No se pudo identificar de forma única el comentario creado.',
    };
  }

  /**
   * @deprecated Use submitReview() with comments[] instead.
   */
  async inlineSuggestion(
    owner: string,
    repo: string,
    number: number,
    body: string,
    path: string,
    line: number,
    suggestion: string,
  ): Promise<InlineCommentResult> {
    const suggestionBody = `${body}\n\n\`\`\`suggestion\n${suggestion}\n\`\`\``;
    return this.inlineComment(owner, repo, number, suggestionBody, path, line);
  }
}
