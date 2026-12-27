import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { listReviewComments } from '../../tools/list-review-comments.js';
import type { PullReviewCommentResponse } from '../../types/client.types.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { listReviewComments?: ReturnType<typeof vi.fn> } = {}) {
  return {
    listReviewComments: methods.listReviewComments ?? vi.fn(),
  } as unknown as Client;
}

function makeComment(
  overrides: Partial<PullReviewCommentResponse> = {},
): PullReviewCommentResponse {
  const id = overrides.id ?? 101;

  return {
    id,
    body: 'Esta línea no maneja el 404',
    path: 'src/index.ts',
    position: 12,
    original_position: 12,
    resolver: null,
    user: { login: 'octo' },
    pull_request_review_id: 44,
    created_at: '2026-12-11T10:00:00Z',
    html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42#issuecomment-${id}`,
    ...overrides,
  };
}

describe('listReviewComments', () => {
  it('maps the Gitea comment into the thread entry shape inside an envelope', async () => {
    const listReviewCommentsMock = vi.fn().mockResolvedValue([makeComment()]);
    const client = makeClient({ listReviewComments: listReviewCommentsMock });

    const result = await listReviewComments(client, { owner, repo, number: 42 });

    expect(listReviewCommentsMock).toHaveBeenCalledWith(owner, repo, 42, undefined);
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      comments: [
        {
          id: 101,
          review_id: 44,
          path: 'src/index.ts',
          line: 12,
          author: 'octo',
          resolved: false,
          created_at: '2026-12-11T10:00:00Z',
          body: 'Esta línea no maneja el 404',
          url: `https://gitea.example.com/${owner}/${repo}/pulls/42#issuecomment-101`,
        },
      ],
    });
  });

  it('computes resolved from the resolver field', async () => {
    const client = makeClient({
      listReviewComments: vi
        .fn()
        .mockResolvedValue([
          makeComment({ resolver: { login: 'octo' } }),
          makeComment({ id: 102, resolver: null }),
        ]),
    });

    const result = await listReviewComments(client, { owner, repo, number: 42 });
    const entries = JSON.parse(result.content[0].text).comments;

    expect(entries.map((entry: { resolved: boolean }) => entry.resolved)).toEqual([true, false]);
  });

  it('keeps a null line as null instead of inventing a number', async () => {
    const client = makeClient({
      listReviewComments: vi.fn().mockResolvedValue([makeComment({ position: null })]),
    });

    const result = await listReviewComments(client, { owner, repo, number: 42 });

    expect(JSON.parse(result.content[0].text).comments[0].line).toBeNull();
  });

  it('reports a position of 0 as null (Gitea meaning: not anchored)', async () => {
    const client = makeClient({
      listReviewComments: vi.fn().mockResolvedValue([makeComment({ position: 0 })]),
    });

    const result = await listReviewComments(client, { owner, repo, number: 42 });

    expect(JSON.parse(result.content[0].text).comments[0].line).toBeNull();
  });

  it('passes review_id through to the client', async () => {
    const listReviewCommentsMock = vi.fn().mockResolvedValue([]);
    const client = makeClient({ listReviewComments: listReviewCommentsMock });

    await listReviewComments(client, { owner, repo, number: 42, review_id: 7 });

    expect(listReviewCommentsMock).toHaveBeenCalledWith(owner, repo, 42, 7);
  });

  it('returns an empty list as a success, not an error', async () => {
    const client = makeClient({ listReviewComments: vi.fn().mockResolvedValue([]) });

    const result = await listReviewComments(client, { owner, repo, number: 42 });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({ comments: [] });
  });

  it('translates a missing pull request into a tool error naming the number', async () => {
    const client = makeClient({
      listReviewComments: vi
        .fn()
        .mockRejectedValue(
          new NotFoundError(
            `https://gitea.example.com/api/v1/repos/${owner}/${repo}/pulls/42/reviews`,
          ),
        ),
    });

    const result = await listReviewComments(client, { owner, repo, number: 42 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#42');
  });

  it('returns only the { comments } envelope: no cursor, next_cursor, page or limit keys', async () => {
    const client = makeClient({
      listReviewComments: vi.fn().mockResolvedValue([makeComment()]),
    });

    const result = await listReviewComments(client, { owner, repo, number: 42 });
    const parsed = JSON.parse(result.content[0].text);

    expect(Object.keys(parsed)).toEqual(['comments']);
    expect(result.content[0].text).not.toContain('"page"');
    expect(result.content[0].text).not.toContain('"limit"');
    expect(result.content[0].text).not.toContain('next_cursor');
  });
});
