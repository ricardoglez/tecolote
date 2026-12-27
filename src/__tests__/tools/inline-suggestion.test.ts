import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { inlineSuggestion } from '../../tools/inline-suggestion.js';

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
  body: 'Use a more descriptive name.',
  path: 'src/index.ts',
  line: 10,
  suggestion: 'const descriptiveName = value;',
};

describe('inlineSuggestion', () => {
  it('adds an inline suggestion with a code block and returns honest ids', async () => {
    const inlineCommentMock = vi.fn().mockResolvedValue({ review_id: 789, comment_id: 321 });
    const client = makeClient({ inlineComment: inlineCommentMock });

    const result = await inlineSuggestion(client, args);

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({ id: 789, review_id: 789, comment_id: 321 });

    expect(inlineCommentMock).toHaveBeenCalledWith(
      owner,
      repo,
      42,
      expect.stringContaining('```suggestion'),
      'src/index.ts',
      10,
    );
    expect(inlineCommentMock).toHaveBeenCalledWith(
      owner,
      repo,
      42,
      expect.stringContaining('const descriptiveName = value;'),
      'src/index.ts',
      10,
    );
  });

  it('returns comment_id null with a warning when it cannot be matched unambiguously', async () => {
    const warning = 'No se pudo identificar de forma única el comentario creado.';
    const client = makeClient({
      inlineComment: vi.fn().mockResolvedValue({ review_id: 789, comment_id: null, warning }),
    });

    const result = await inlineSuggestion(client, args);

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      id: 789,
      review_id: 789,
      comment_id: null,
      warning,
    });
  });

  it('translates API errors to tool errors for a non-existent PR', async () => {
    const client = makeClient({
      inlineComment: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99/comments'),
      ),
    });

    const result = await inlineSuggestion(client, {
      owner,
      repo,
      number: 99,
      body: 'Rename this.',
      path: 'src/index.ts',
      line: 10,
      suggestion: 'newName',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });
});
