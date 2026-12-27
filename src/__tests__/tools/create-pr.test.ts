import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { createPr } from '../../tools/create-pr.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { createPR?: ReturnType<typeof vi.fn> } = {}) {
  return {
    createPR: methods.createPR ?? vi.fn(),
  } as unknown as Client;
}

describe('createPr', () => {
  it('creates a PR and returns number + URL', async () => {
    const client = makeClient({
      createPR: vi.fn().mockResolvedValue({
        number: 7,
        url: `https://gitea.example.com/${owner}/${repo}/pulls/7`,
      }),
    });

    const result = await createPr(client, {
      owner,
      repo,
      title: 'Add feature',
      head: 'feature',
      base: 'main',
      body: 'Body text',
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({
      number: 7,
      url: `https://gitea.example.com/${owner}/${repo}/pulls/7`,
    });
  });

  it('throws a validation error when title is missing', async () => {
    const client = makeClient();
    const args = { owner, repo, head: 'feature', base: 'main' } as any;

    await expect(createPr(client, args)).rejects.toThrow(/title/i);
  });

  it('translates API errors to tool errors', async () => {
    const client = makeClient({
      createPR: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls'),
      ),
    });

    const result = await createPr(client, {
      owner,
      repo,
      title: 'Add feature',
      head: 'feature',
      base: 'main',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
  });
});
