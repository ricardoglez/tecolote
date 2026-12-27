import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { inlineComment } from '../../tools/inline-comment.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { inlineComment?: ReturnType<typeof vi.fn> } = {}) {
  return {
    inlineComment: methods.inlineComment ?? vi.fn(),
  } as unknown as Client;
}

const args = {
  owner,
  repo,
  number: 42,
  body: 'Consider renaming this variable.',
  path: 'src/index.ts',
  line: 10,
};

describe('inlineComment', () => {
  it('adds an inline comment and returns review_id, comment_id and the deprecated id alias', async () => {
    const client = makeClient({
      inlineComment: vi.fn().mockResolvedValue({ review_id: 456, comment_id: 789 }),
    });

    const result = await inlineComment(client, args);

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({ id: 456, review_id: 456, comment_id: 789 });
  });

  it('keeps id as a deprecated alias of review_id', async () => {
    const client = makeClient({
      inlineComment: vi.fn().mockResolvedValue({ review_id: 456, comment_id: 789 }),
    });

    const result = await inlineComment(client, args);
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.id).toBe(456);
    expect(parsed.id).toBe(parsed.review_id);
  });

  it('returns comment_id null with a warning when it cannot be matched unambiguously', async () => {
    const warning = 'No se pudo identificar de forma única el comentario creado.';
    const client = makeClient({
      inlineComment: vi.fn().mockResolvedValue({ review_id: 456, comment_id: null, warning }),
    });

    const result = await inlineComment(client, args);

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      id: 456,
      review_id: 456,
      comment_id: null,
      warning,
    });
  });

  it('throws a validation error when path is missing', async () => {
    const client = makeClient();
    const missingPath = { owner, repo, number: 42, body: 'note', line: 10 } as any;

    await expect(inlineComment(client, missingPath)).rejects.toThrow(/path/i);
  });

  it('throws a validation error when line is missing', async () => {
    const client = makeClient();
    const missingLine = { owner, repo, number: 42, body: 'note', path: 'src/index.ts' } as any;

    await expect(inlineComment(client, missingLine)).rejects.toThrow(/line/i);
  });

  it('translates API errors to tool errors for a non-existent PR', async () => {
    const client = makeClient({
      inlineComment: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99/comments'),
      ),
    });

    const result = await inlineComment(client, {
      owner,
      repo,
      number: 99,
      body: 'note',
      path: 'src/index.ts',
      line: 10,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });
});
