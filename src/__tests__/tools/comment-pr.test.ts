import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { commentPr } from '../../tools/comment-pr.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { commentPR?: ReturnType<typeof vi.fn> } = {}) {
  return {
    commentPR: methods.commentPR ?? vi.fn(),
  } as unknown as Client;
}

describe('commentPr', () => {
  it('adds a top-level comment and returns id + URL', async () => {
    const client = makeClient({
      commentPR: vi.fn().mockResolvedValue({
        id: 123,
        url: `https://gitea.example.com/${owner}/${repo}/issues/42#issuecomment-123`,
      }),
    });

    const result = await commentPr(client, {
      owner,
      repo,
      number: 42,
      body: 'Great work!',
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({
      id: 123,
      url: `https://gitea.example.com/${owner}/${repo}/issues/42#issuecomment-123`,
    });
  });

  it('translates API errors to tool errors for a non-existent PR', async () => {
    const client = makeClient({
      commentPR: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/issues/99/comments'),
      ),
    });

    const result = await commentPr(client, {
      owner,
      repo,
      number: 99,
      body: 'Comment text',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });
});
