import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { replyComment } from '../../tools/reply-comment.js';
import { replyCommentInputSchema } from '../../types/tools/review-threads.types.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { replyReviewComment?: ReturnType<typeof vi.fn> } = {}) {
  return {
    replyReviewComment: methods.replyReviewComment ?? vi.fn(),
  } as unknown as Client;
}

function makeReply(id = 103) {
  return {
    id,
    body: 'Corregido en el último commit',
    path: 'src/index.ts',
    position: 12,
    original_position: 12,
    resolver: null,
    user: { login: 'octo' },
    pull_request_review_id: 44,
    created_at: '2026-12-11T10:00:00Z',
    html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42#issuecomment-${id}`,
  };
}

describe('replyCommentInputSchema', () => {
  it('rejects an empty body', () => {
    const result = replyCommentInputSchema.safeParse({
      owner,
      repo,
      number: 42,
      comment_id: 101,
      body: '',
    });

    expect(result.success).toBe(false);
  });

  it('rejects a missing comment_id', () => {
    const result = replyCommentInputSchema.safeParse({
      owner,
      repo,
      number: 42,
      body: 'Hola',
    });

    expect(result.success).toBe(false);
  });

  it('accepts a well formed reply', () => {
    const result = replyCommentInputSchema.safeParse({
      owner,
      repo,
      number: 42,
      comment_id: 101,
      body: 'Hola',
    });

    expect(result.success).toBe(true);
  });
});

describe('replyComment', () => {
  it('delegates to the client and returns the created comment', async () => {
    const replyReviewComment = vi.fn().mockResolvedValue(makeReply());
    const client = makeClient({ replyReviewComment });

    const result = await replyComment(client, {
      owner,
      repo,
      number: 42,
      comment_id: 101,
      body: 'Corregido en el último commit',
    });

    expect(replyReviewComment).toHaveBeenCalledWith(
      owner,
      repo,
      42,
      101,
      'Corregido en el último commit',
    );
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      id: 103,
      path: 'src/index.ts',
      line: 12,
      created_at: '2026-12-11T10:00:00Z',
      url: `https://gitea.example.com/${owner}/${repo}/pulls/42#issuecomment-103`,
    });
  });

  it('keeps a null line as null', async () => {
    const replyReviewComment = vi
      .fn()
      .mockResolvedValue({ ...makeReply(), position: null });
    const client = makeClient({ replyReviewComment });

    const result = await replyComment(client, {
      owner,
      repo,
      number: 42,
      comment_id: 101,
      body: 'ok',
    });

    expect(JSON.parse(result.content[0].text).line).toBeNull();
  });

  it('translates a missing comment into a tool error naming the id', async () => {
    const client = makeClient({
      replyReviewComment: vi
        .fn()
        .mockRejectedValue(new NotFoundError(`https://gitea.example.com/api/v1/repos/${owner}/${repo}/pulls/42/comments/101/replies`)),
    });

    const result = await replyComment(client, {
      owner,
      repo,
      number: 42,
      comment_id: 101,
      body: 'ok',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('101');
  });
});
