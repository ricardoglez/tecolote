import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { resolveComment } from '../../tools/resolve-comment.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { resolveReviewComment?: ReturnType<typeof vi.fn> } = {}) {
  return {
    resolveReviewComment: methods.resolveReviewComment ?? vi.fn(),
  } as unknown as Client;
}

describe('resolveComment', () => {
  it('cierra el hilo y devuelve el comment_id marcado como resuelto', async () => {
    const resolveReviewComment = vi.fn().mockResolvedValue(undefined);
    const client = makeClient({ resolveReviewComment });

    const result = await resolveComment(client, { owner, repo, comment_id: 7 });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({ comment_id: 7, resolved: true });
    expect(resolveReviewComment).toHaveBeenCalledWith(owner, repo, 7);
  });

  it('devuelve error legible cuando el comentario no existe', async () => {
    const client = makeClient({
      resolveReviewComment: vi.fn().mockRejectedValue(new NotFoundError('pulls/comments/999')),
    });

    const result = await resolveComment(client, { owner, repo, comment_id: 999 });

    expect(result.isError).toBe(true);
  });
});
