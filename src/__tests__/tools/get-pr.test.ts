import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { getPr } from '../../tools/get-pr.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { getPR?: ReturnType<typeof vi.fn> } = {}) {
  return {
    getPR: methods.getPR ?? vi.fn(),
  } as unknown as Client;
}

describe('getPr', () => {
  it('returns full pull request details', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({
        number: 42,
        title: 'Fix everything',
        body: 'This PR fixes all the things.',
        state: 'open',
        user: { login: 'alice' },
        base: { ref: 'main' },
        head: { ref: 'fix-everything' },
        html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
      }),
    });

    const result = await getPr(client, { owner, repo, number: 42 });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({
      number: 42,
      title: 'Fix everything',
      body: 'This PR fixes all the things.',
      author: 'alice',
      state: 'open',
      base: 'main',
      head: 'fix-everything',
      url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
    });
  });

  it('returns an error for a non-existent pull request', async () => {
    const client = makeClient({
      getPR: vi.fn().mockRejectedValue(new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99')),
    });

    const result = await getPr(client, { owner, repo, number: 99 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });
});
