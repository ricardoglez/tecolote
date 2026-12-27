import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from '../client.js';
import { AuthError, PermissionError, NotFoundError, RateLimitError, ServerError, TimeoutError, ValidationError } from '../errors.js';
import { ReviewEvent } from '../types/client.types.js';
import { PrState } from '../types/pr.types.js';
import { MAX_LIMIT } from '../pagination.js';

const owner = 'octo';
const repo = 'test-repo';

function makeResponse(status: number, body: unknown, headersInit?: HeadersInit): Response {
  const headers = new Headers(headersInit);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    url: 'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls',
    headers,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

describe('Client', () => {
  beforeEach(() => {
    vi.stubEnv('GITEA_BASE_URL', 'https://gitea.example.com');
    vi.stubEnv('GITEA_TOKEN', 'test-token');
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('constructor requires GITEA_BASE_URL and GITEA_TOKEN env vars', () => {
    vi.unstubAllEnvs();
    vi.stubEnv('GITEA_BASE_URL', '');
    vi.stubEnv('GITEA_TOKEN', '');
    expect(() => new Client()).toThrow();

    vi.unstubAllEnvs();
    vi.stubEnv('GITEA_BASE_URL', 'https://gitea.example.com');
    vi.stubEnv('GITEA_TOKEN', '');
    expect(() => new Client()).toThrow();

    vi.unstubAllEnvs();
    vi.stubEnv('GITEA_BASE_URL', '');
    vi.stubEnv('GITEA_TOKEN', 'test-token');
    expect(() => new Client()).toThrow();
  });

  it('get() sends proper auth and headers', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(200, [{ number: 1 }]));

    const client = new Client();
    await client.listPRs(owner, repo);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    const init = call[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('token test-token');
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('getCommitStatus GETs the combined status endpoint and returns the response', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    const combinedStatus = {
      sha: 'abc123fullsha',
      state: 'success',
      total_count: 1,
      statuses: [
        {
          context: 'CI / test',
          status: 'success',
          description: 'Tests passed',
          target_url: '/octo/test-repo/actions/runs/1/jobs/1',
        },
      ],
    };
    fetchMock.mockResolvedValueOnce(makeResponse(200, combinedStatus));

    const client = new Client();
    const result = await client.getCommitStatus(owner, repo, 'abc123');

    expect(result).toEqual(combinedStatus);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      'https://gitea.example.com/api/v1/repos/octo/test-repo/commits/abc123/status',
    );
    expect((init as RequestInit).method).toBe('GET');
  });

  it('getCommitStatus maps 404 to NotFoundError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(404, { message: 'object does not exist' }));

    const client = new Client();
    await expect(client.getCommitStatus(owner, repo, 'missing')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('getCommitStatus maps 403 to PermissionError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(
      makeResponse(403, { message: 'missing scope read:repository' }),
    );

    const client = new Client();
    const error = await client.getCommitStatus(owner, repo, 'abc123').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PermissionError);
    expect((error as PermissionError).toMessage()).toContain('read:repository');
  });

  it('401 response -> AuthError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(401, { message: 'Unauthorized' }));

    const client = new Client();
    await expect(client.listPRs(owner, repo)).rejects.toBeInstanceOf(AuthError);
  });

  it('403 response -> PermissionError with the reason Gitea sent, never an AuthError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(
      makeResponse(403, {
        message: 'token does not have at least one of required scope(s), required=[write:issue]',
      }),
    );

    const client = new Client();
    const error = await client.listPRs(owner, repo).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PermissionError);
    expect(error).not.toBeInstanceOf(AuthError);
    expect((error as PermissionError).toMessage()).toContain('write:issue');
  });

  it('resolveReviewComment POSTs to /pulls/comments/{id}/resolve and accepts a 204 without body', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(204, ''));

    const client = new Client();
    await expect(client.resolveReviewComment(owner, repo, 7)).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(String(url)).toBe(
      'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/comments/7/resolve',
    );
    expect((init as RequestInit).method).toBe('POST');
  });

  it('unresolveReviewComment POSTs to /pulls/comments/{id}/unresolve', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(204, ''));

    const client = new Client();
    await expect(client.unresolveReviewComment(owner, repo, 7)).resolves.toBeUndefined();

    const [url] = fetchMock.mock.calls.at(-1)!;
    expect(String(url)).toBe(
      'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/comments/7/unresolve',
    );
  });

  it('resolveReviewComment maps 403 to PermissionError and 404 to NotFoundError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    const client = new Client();

    fetchMock.mockResolvedValueOnce(makeResponse(403, { message: 'missing scope write:repository' }));
    await expect(client.resolveReviewComment(owner, repo, 7)).rejects.toBeInstanceOf(PermissionError);

    fetchMock.mockResolvedValueOnce(makeResponse(404, { message: 'Not Found' }));
    await expect(client.resolveReviewComment(owner, repo, 7)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('404 response -> NotFoundError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(404, { message: 'Not Found' }));

    const client = new Client();
    await expect(client.listPRs(owner, repo)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('429 response -> RateLimitError with retry', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(429, { message: 'Too Many Requests' }, { 'retry-after': '60' }));

    const client = new Client({ retryDelayMs: 0, maxAttempts: 1 });
    await expect(client.listPRs(owner, repo)).rejects.toBeInstanceOf(RateLimitError);
  });

  it('5xx response -> ServerError', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(makeResponse(500, { message: 'Server Error' }));

    const client = new Client({ retryDelayMs: 0, maxAttempts: 1 });
    await expect(client.listPRs(owner, repo)).rejects.toBeInstanceOf(ServerError);
  });

  it('retries on 429 up to 3 times and succeeds if it recovers', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock
      .mockResolvedValueOnce(makeResponse(429, { message: 'Too Many Requests' }))
      .mockResolvedValueOnce(makeResponse(429, { message: 'Too Many Requests' }))
      .mockResolvedValueOnce(makeResponse(200, [{ number: 1 }]));

    const client = new Client({ retryDelayMs: 0, maxAttempts: 3 });
    await expect(client.listPRs(owner, repo)).resolves.toEqual([{ number: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries on 5xx up to 3 times and succeeds if it recovers', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock
      .mockResolvedValueOnce(makeResponse(500, { message: 'Server Error' }))
      .mockResolvedValueOnce(makeResponse(502, { message: 'Bad Gateway' }))
      .mockResolvedValueOnce(makeResponse(200, [{ number: 2 }]));

    const client = new Client({ retryDelayMs: 0, maxAttempts: 3 });
    await expect(client.listPRs(owner, repo)).resolves.toEqual([{ number: 2 }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after 3 attempts on 429', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValue(makeResponse(429, { message: 'Too Many Requests' }));

    const client = new Client({ retryDelayMs: 0, maxAttempts: 3 });
    await expect(client.listPRs(owner, repo)).rejects.toBeInstanceOf(RateLimitError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after 3 attempts on 5xx', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValue(makeResponse(500, { message: 'Server Error' }));

    const client = new Client({ retryDelayMs: 0, maxAttempts: 3 });
    await expect(client.listPRs(owner, repo)).rejects.toBeInstanceOf(ServerError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('updatePR sends a PATCH to the pull request URL', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(
      makeResponse(200, {
        number: 42,
        title: 'Updated title',
        state: 'closed',
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
      }),
    );

    const client = new Client();
    const result = await client.updatePR(owner, repo, 42, { title: 'Updated title' });

    expect(result).toEqual({
      number: 42,
      title: 'Updated title',
      state: PrState.Closed,
      html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    expect(call[0]).toBe(`https://gitea.example.com/api/v1/repos/${owner}/${repo}/pulls/42`);
    const init = call[1] as RequestInit;
    expect(init.method).toBe('PATCH');
  });

  it('updatePR sends a partial payload with only the provided fields', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(
      makeResponse(200, {
        number: 42,
        title: 'Updated title',
        state: 'open',
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
      }),
    );

    const client = new Client();
    await client.updatePR(owner, repo, 42, { title: 'Updated title' });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const payload = JSON.parse(init.body as string);
    expect(payload).toEqual({ title: 'Updated title' });
    expect(payload).not.toHaveProperty('body');
    expect(payload).not.toHaveProperty('state');
  });

  it('updatePR sends an empty body instead of omitting it', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(
      makeResponse(200, {
        number: 42,
        title: 'Updated title',
        state: 'open',
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
      }),
    );

    const client = new Client();
    await client.updatePR(owner, repo, 42, { body: '' });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ body: '' });
  });

  it('updatePR sends auth and JSON content-type headers', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockResolvedValueOnce(
      makeResponse(200, {
        number: 42,
        title: 'Updated title',
        state: 'open',
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
      }),
    );

    const client = new Client();
    await client.updatePR(owner, repo, 42, { state: PrState.Open });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('token test-token');
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('updatePR rejects an update without fields before any request', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);

    const client = new Client();
    await expect(client.updatePR(owner, repo, 42, {})).rejects.toBeInstanceOf(ValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exposes all required methods', () => {
    const client = new Client();
    expect(typeof client.listPRs).toBe('function');
    expect(typeof client.getPR).toBe('function');
    expect(typeof client.getPRDiff).toBe('function');
    expect(typeof client.getCommitStatus).toBe('function');
    expect(typeof client.createPR).toBe('function');
    expect(typeof client.updatePR).toBe('function');
    expect(typeof client.commentPR).toBe('function');
    expect(typeof client.inlineComment).toBe('function');
    expect(typeof client.inlineSuggestion).toBe('function');
    expect(typeof client.approvePR).toBe('function');
    expect(typeof client.rejectPR).toBe('function');
  });

  describe('timeouts', () => {
    it('convierte un timeout del fetch en TimeoutError con la URL y los segundos', async () => {
      vi.mocked(globalThis.fetch).mockRejectedValueOnce(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );

      const client = new Client();
      const error = await client.getPR(owner, repo, 1).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(TimeoutError);
      expect((error as TimeoutError).toMessage()).toBe(
        'Request to Gitea at https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/1 timed out after 30s.',
      );
    });

    it('respeta el timeout configurado al armar el mensaje', async () => {
      vi.mocked(globalThis.fetch).mockRejectedValueOnce(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );

      const client = new Client({ timeoutMs: 5_000 });
      const error = await client.getPR(owner, repo, 1).catch((e: unknown) => e);

      expect((error as TimeoutError).toMessage()).toContain('timed out after 5s.');
    });

    it('no disfraza otros errores de red como timeout', async () => {
      vi.mocked(globalThis.fetch).mockRejectedValue(new TypeError('fetch failed'));

      const client = new Client();

      await expect(client.getPR(owner, repo, 1)).rejects.toBeInstanceOf(TypeError);
      await expect(client.getPR(owner, repo, 1)).rejects.not.toBeInstanceOf(TimeoutError);
    });
  });

  describe('submitReview: mapeo al payload que espera Gitea', () => {
    const reviewsUrl = 'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/12/reviews';

    function lastRequest() {
      const [url, init] = vi.mocked(globalThis.fetch).mock.calls.at(-1)!;
      const body = (init as RequestInit).body;
      return { url: String(url), body: body ? JSON.parse(String(body)) : undefined };
    }

    it('aprueba: manda el evento APPROVED y nada más', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        makeResponse(200, { id: 99, state: 'APPROVED' }),
      );

      const client = new Client();
      const result = await client.submitReview({
        owner,
        repo,
        number: 12,
        event: ReviewEvent.Approve,
      });

      expect(lastRequest().url).toBe(reviewsUrl);
      expect(lastRequest().body).toEqual({ event: 'APPROVED' });
      expect(result).toEqual({ id: 99, state: 'APPROVED' });
    });

    it('pide cambios: incluye body y commit_id', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(makeResponse(200, { id: 100 }));

      const client = new Client();
      await client.submitReview({
        owner,
        repo,
        number: 12,
        event: ReviewEvent.RequestChanges,
        body: 'faltan tests del cliente',
        commit_id: 'abc123',
      });

      expect(lastRequest().body).toEqual({
        event: 'REQUEST_CHANGES',
        body: 'faltan tests del cliente',
        commit_id: 'abc123',
      });
    });

    it('comentario sobre línea nueva: manda new_position', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(makeResponse(200, { id: 101 }));

      const client = new Client();
      await client.submitReview({
        owner,
        repo,
        number: 12,
        event: ReviewEvent.Comment,
        comments: [{ path: 'src/a.ts', body: 'ojo aquí', line: 7 }],
      });

      expect(lastRequest().body).toEqual({
        event: 'COMMENT',
        comments: [{ path: 'src/a.ts', body: 'ojo aquí', new_position: 7 }],
      });
    });

    it('comentario sobre línea borrada: manda old_position y NO new_position', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(makeResponse(200, { id: 102 }));

      const client = new Client();
      await client.submitReview({
        owner,
        repo,
        number: 12,
        event: ReviewEvent.Comment,
        comments: [{ path: 'src/b.ts', body: 'esto se va', old_line: 3 }],
      });

      expect(lastRequest().body).toEqual({
        event: 'COMMENT',
        comments: [{ path: 'src/b.ts', body: 'esto se va', old_position: 3 }],
      });
    });

    it('comentario con las dos líneas: manda new_position y old_position', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(makeResponse(200, { id: 104 }));

      const client = new Client();
      await client.submitReview({
        owner,
        repo,
        number: 12,
        event: ReviewEvent.Comment,
        comments: [{ path: 'src/c.ts', body: 'se movió', line: 12, old_line: 9 }],
      });

      expect(lastRequest().body).toEqual({
        event: 'COMMENT',
        comments: [{ path: 'src/c.ts', body: 'se movió', new_position: 12, old_position: 9 }],
      });
    });

    it('sin comentarios: no manda el arreglo comments', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(makeResponse(200, { id: 103 }));

      const client = new Client();
      await client.submitReview({
        owner,
        repo,
        number: 12,
        event: ReviewEvent.Comment,
        comments: [],
      });

      expect(lastRequest().body).not.toHaveProperty('comments');
    });

    it('propaga el 404 como NotFoundError', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        makeResponse(404, { message: 'pull request not found' }),
      );

      const client = new Client();
      await expect(
        client.submitReview({ owner, repo, number: 404, event: ReviewEvent.Approve }),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('review threads: replies y listado', () => {
    function makeThreadComment(id: number, position: number | null = 12) {
      return {
        id,
        body: `comentario ${id}`,
        path: 'src/index.ts',
        position,
        original_position: position,
        resolver: null,
        user: { login: 'octo' },
        created_at: '2026-12-11T10:00:00Z',
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42#issuecomment-${id}`,
      };
    }

    it('replyReviewComment POSTs al endpoint de replies con sólo el body', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockResolvedValueOnce(makeResponse(201, makeThreadComment(103)));

      const client = new Client();
      const created = await client.replyReviewComment(owner, repo, 42, 101, 'Corregido');

      const [url, init] = fetchMock.mock.calls.at(-1)!;
      expect(String(url)).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/comments/101/replies',
      );
      expect((init as RequestInit).method).toBe('POST');
      expect(JSON.parse(String((init as RequestInit).body))).toEqual({ body: 'Corregido' });
      expect(created.id).toBe(103);
    });

    it('replyReviewComment mapea 403 a PermissionError y 404 a NotFoundError', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      const client = new Client();

      fetchMock.mockResolvedValueOnce(makeResponse(403, { message: 'missing scope write:issue' }));
      await expect(client.replyReviewComment(owner, repo, 42, 101, 'x')).rejects.toBeInstanceOf(
        PermissionError,
      );

      fetchMock.mockResolvedValueOnce(makeResponse(404, { message: 'comment does not exist' }));
      await expect(client.replyReviewComment(owner, repo, 42, 101, 'x')).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });

    it('listReviewComments recorre reviews y pide sólo los que tienen comentarios', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(
          makeResponse(200, [
            { id: 5, comments_count: 2 },
            { id: 6, comments_count: 0 },
          ]),
        )
        .mockResolvedValueOnce(makeResponse(200, [makeThreadComment(101), makeThreadComment(102, null)]));

      const client = new Client();
      const result = await client.listReviewComments(owner, repo, 42);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const urls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(urls[0]).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews?page=1&limit=50',
      );
      expect(urls[1]).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews/5/comments',
      );
      expect(result.map((c) => c.id)).toEqual([101, 102]);
      expect(result[1].position).toBeNull();
    });

    it('listReviewComments con review_id hace una sola petición', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockResolvedValueOnce(makeResponse(200, [makeThreadComment(101)]));

      const client = new Client();
      const result = await client.listReviewComments(owner, repo, 42, 7);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews/7/comments',
      );
      expect(result).toHaveLength(1);
    });

    it('listReviewComments sin comentarios no pide ningún review', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockResolvedValueOnce(makeResponse(200, [{ id: 5, comments_count: 0 }]));

      const client = new Client();
      const result = await client.listReviewComments(owner, repo, 42);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result).toEqual([]);
    });

    it('listReviewComments pagina /reviews y junta comentarios de varias páginas', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      const firstPage = Array.from({ length: MAX_LIMIT }, (_, i) => ({
        id: i + 1,
        comments_count: i === 0 ? 1 : 0,
      }));
      fetchMock
        .mockResolvedValueOnce(makeResponse(200, firstPage))
        .mockResolvedValueOnce(makeResponse(200, [{ id: 51, comments_count: 1 }]))
        .mockResolvedValueOnce(makeResponse(200, [makeThreadComment(101)]))
        .mockResolvedValueOnce(makeResponse(200, [makeThreadComment(102)]));

      const client = new Client();
      const result = await client.listReviewComments(owner, repo, 42);

      expect(result.map((c) => c.id)).toEqual([101, 102]);

      const urls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(urls[0]).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews?page=1&limit=50',
      );
      expect(urls[1]).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews?page=2&limit=50',
      );
      expect(urls[2]).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews/1/comments',
      );
      expect(urls[3]).toBe(
        'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews/51/comments',
      );
    });

    it('listReviewComments acota el fan-out de comentarios a 4 en vuelo', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      const reviews = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, comments_count: 1 }));

      let inFlight = 0;
      let maxInFlight = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/reviews/')) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await gate;
          inFlight -= 1;
          return makeResponse(200, [makeThreadComment(1)]);
        }
        return makeResponse(200, reviews);
      });

      const client = new Client();
      const promise = client.listReviewComments(owner, repo, 42);

      await vi.waitFor(() => expect(inFlight).toBe(4));
      expect(maxInFlight).toBe(4);

      release();
      const result = await promise;

      expect(result).toHaveLength(10);
      expect(maxInFlight).toBe(4);
    });
  });

  describe('submitReview: retry:false en la publicación validada (F3 1.2, blocker F-1)', () => {
    it('con retry:false un 500 se llama UNA vez y sube ServerError', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockImplementation(async () => makeResponse(500, { message: 'boom' }));

      const client = new Client({ maxAttempts: 3, retryDelayMs: 1 });
      await expect(
        client.submitReview({
          owner,
          repo,
          number: 42,
          event: ReviewEvent.Comment,
          body: 'b',
          retry: false,
        }),
      ).rejects.toBeInstanceOf(ServerError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('con retry:false un 429 tampoco se reintenta', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockImplementation(async () => {
        const headers = new Headers({ 'retry-after': '1' });
        return makeResponse(429, { message: 'slow down' }, headers);
      });

      const client = new Client({ maxAttempts: 3, retryDelayMs: 1 });
      await expect(
        client.submitReview({
          owner,
          repo,
          number: 42,
          event: ReviewEvent.Comment,
          body: 'b',
          retry: false,
        }),
      ).rejects.toBeInstanceOf(RateLimitError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('sin retry:false (primitiva submit_review) el POST de review NO reintenta 5xx (F5 D3)', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockResolvedValue(makeResponse(500, { message: 'boom' }));

      const client = new Client({ maxAttempts: 3, retryDelayMs: 1 });
      await expect(
        client.submitReview({ owner, repo, number: 42, event: ReviewEvent.Comment, body: 'b' }),
      ).rejects.toBeInstanceOf(ServerError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('el POST de review SÍ reintenta 429', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(makeResponse(429, { message: 'slow down' }))
        .mockResolvedValueOnce(makeResponse(201, { id: 7, state: 'COMMENT', html_url: 'http://x/7' }));

      const client = new Client({ maxAttempts: 3, retryDelayMs: 0 });
      const result = await client.submitReview({ owner, repo, number: 42, event: ReviewEvent.Comment, body: 'b' });
      expect(result.id).toBe(7);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('un PATCH con 5xx NO se reintenta (una sola petición)', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockResolvedValue(makeResponse(500, { message: 'boom' }));

      const client = new Client({ maxAttempts: 3, retryDelayMs: 1 });
      await expect(client.updatePR(owner, repo, 42, { title: 'x' })).rejects.toBeInstanceOf(ServerError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('un PATCH con 429 espera el Retry-After (7s) antes de reintentar', async () => {
      vi.useFakeTimers();
      try {
        const fetchMock = vi.mocked(globalThis.fetch);
        fetchMock
          .mockResolvedValueOnce(
            makeResponse(429, { message: 'slow down' }, new Headers({ 'retry-after': '7' })),
          )
          .mockResolvedValueOnce(makeResponse(200, { number: 42, title: 'x' }));

        const client = new Client({ maxAttempts: 3, retryDelayMs: 100 });
        const pending = client.updatePR(owner, repo, 42, { title: 'x' });
        await vi.advanceTimersByTimeAsync(6999);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2);
        await pending;
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('resolve_comment (POST) con 5xx tampoco se reintenta', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockResolvedValue(makeResponse(500, { message: 'boom' }));

      const client = new Client({ maxAttempts: 3, retryDelayMs: 1 });
      await expect(client.resolveReviewComment(owner, repo, 99)).rejects.toBeInstanceOf(ServerError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('un GET normal sí sigue reintentando 5xx (el no-retry 5xx es de las mutaciones)', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(makeResponse(500, { message: 'boom' }))
        .mockResolvedValueOnce(makeResponse(200, { ok: true }));

      const client = new Client({ maxAttempts: 2, retryDelayMs: 1 });
      await expect(client.get('/repos/octo/test-repo')).resolves.toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('listPullReviews: lectura acotada para la reconciliación (F3 1.2)', () => {
    it('pagina hasta una página incompleta y tolera body null', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      const page1 = Array.from({ length: MAX_LIMIT }, (_, i) => ({ id: i + 1, body: 'b' }));
      const page2 = [{ id: 99, body: null, state: 'COMMENT' }];
      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        return makeResponse(200, url.includes('page=2') ? page2 : page1);
      });

      const client = new Client();
      const result = await client.listPullReviews(owner, repo, 42);

      expect(result.entries).toHaveLength(MAX_LIMIT + 1);
      expect(result.truncated).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[0][0])).toContain(
        `/pulls/42/reviews?page=1&limit=${MAX_LIMIT}`,
      );
      expect(String(fetchMock.mock.calls[1][0])).toContain(
        `/pulls/42/reviews?page=2&limit=${MAX_LIMIT}`,
      );
    });

    it('corta en maxPages aunque todas las páginas vengan llenas', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      const full = Array.from({ length: MAX_LIMIT }, (_, i) => ({ id: i + 1, body: 'b' }));
      fetchMock.mockImplementation(async () => makeResponse(200, full));

      const client = new Client();
      const result = await client.listPullReviews(owner, repo, 42, 2);

      expect(result.entries).toHaveLength(MAX_LIMIT * 2);
      expect(result.truncated).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('una respuesta null se trata como vacía', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock.mockImplementation(async () => makeResponse(200, null));

      const client = new Client();
      await expect(client.listPullReviews(owner, repo, 42)).resolves.toEqual({
        entries: [],
        truncated: false,
      });
    });
  });

  describe('inlineComment: ids honestos (review_id + comment_id)', () => {
    function makeComment(id: number, path: string, body: string) {
      return {
        id,
        body,
        path,
        position: 10,
        original_position: 10,
        resolver: null,
        user: { login: 'octo' },
        pull_request_review_id: 55,
        created_at: '2026-12-11T10:00:00Z',
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42#issuecomment-${id}`,
      };
    }

    const commentsUrl =
      'https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/42/reviews/55/comments';

    it('devuelve comment_id real cuando la relectura encuentra una única coincidencia', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(
          makeResponse(200, { id: 55, state: 'COMMENT', html_url: 'https://gitea.example.com/octo/test-repo/pulls/42' }),
        )
        .mockResolvedValueOnce(
          makeResponse(200, [makeComment(100, 'src/a.ts', 'nota'), makeComment(101, 'src/b.ts', 'otra')]),
        );

      const client = new Client();
      const result = await client.inlineComment(owner, repo, 42, 'nota', 'src/a.ts', 10);

      expect(result).toEqual({ review_id: 55, comment_id: 100 });
    });

    it('devuelve comment_id null con warning cuando hay cero coincidencias', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(makeResponse(200, { id: 55, state: 'COMMENT', html_url: '' }))
        .mockResolvedValueOnce(makeResponse(200, [makeComment(100, 'src/b.ts', 'otra')]));

      const client = new Client();
      const result = await client.inlineComment(owner, repo, 42, 'nota', 'src/a.ts', 10);

      expect(result.review_id).toBe(55);
      expect(result.comment_id).toBeNull();
      expect(result.warning).toBeDefined();
    });

    it('devuelve comment_id null con warning cuando hay dos coincidencias', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(makeResponse(200, { id: 55, state: 'COMMENT', html_url: '' }))
        .mockResolvedValueOnce(
          makeResponse(200, [makeComment(100, 'src/a.ts', 'nota'), makeComment(101, 'src/a.ts', 'nota')]),
        );

      const client = new Client();
      const result = await client.inlineComment(owner, repo, 42, 'nota', 'src/a.ts', 10);

      expect(result.review_id).toBe(55);
      expect(result.comment_id).toBeNull();
      expect(result.warning).toBeDefined();
    });

    it('hace un único POST y una única relectura GET', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(makeResponse(200, { id: 55, state: 'COMMENT', html_url: '' }))
        .mockResolvedValueOnce(makeResponse(200, [makeComment(100, 'src/a.ts', 'nota')]));

      const client = new Client();
      await client.inlineComment(owner, repo, 42, 'nota', 'src/a.ts', 10);

      expect(fetchMock).toHaveBeenCalledTimes(2);

      const posts = fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit).method === 'POST',
      );
      const gets = fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit).method === 'GET',
      );

      expect(posts).toHaveLength(1);
      expect(gets).toHaveLength(1);
      expect(String(gets[0][0])).toBe(commentsUrl);
    });

    it('si la relectura falla tras el POST, devuelve comment_id null con warning y no lanza', async () => {
      const fetchMock = vi.mocked(globalThis.fetch);
      fetchMock
        .mockResolvedValueOnce(makeResponse(200, { id: 55, state: 'COMMENT', html_url: '' }))
        .mockRejectedValueOnce(new TypeError('fetch failed'));

      const client = new Client();
      const result = await client.inlineComment(owner, repo, 42, 'nota', 'src/a.ts', 10);

      expect(result.review_id).toBe(55);
      expect(result.comment_id).toBeNull();
      expect(result.warning).toContain('fetch failed');

      const posts = fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit).method === 'POST',
      );
      expect(posts).toHaveLength(1);
    });
  });
});
