import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { unresolveComment } from '../../tools/unresolve-comment.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { unresolveReviewComment?: ReturnType<typeof vi.fn> } = {}) {
  return {
    unresolveReviewComment: methods.unresolveReviewComment ?? vi.fn(),
  } as unknown as Client;
}

describe('unresolveComment', () => {
  it('reabre el hilo y devuelve el comment_id marcado como no resuelto', async () => {
    const unresolveReviewComment = vi.fn().mockResolvedValue(undefined);
    const client = makeClient({ unresolveReviewComment });

    const result = await unresolveComment(client, { owner, repo, comment_id: 7 });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({ comment_id: 7, resolved: false });
    expect(unresolveReviewComment).toHaveBeenCalledWith(owner, repo, 7);
  });

  it('devuelve error legible cuando el comentario no existe', async () => {
    const client = makeClient({
      unresolveReviewComment: vi.fn().mockRejectedValue(new NotFoundError('pulls/comments/999')),
    });

    const result = await unresolveComment(client, { owner, repo, comment_id: 999 });

    expect(result.isError).toBe(true);
  });
});
