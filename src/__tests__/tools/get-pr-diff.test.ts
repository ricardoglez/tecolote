import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { getPrDiff } from '../../tools/get-pr-diff.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { getPRDiff?: ReturnType<typeof vi.fn> } = {}) {
  return {
    getPRDiff: methods.getPRDiff ?? vi.fn(),
  } as unknown as Client;
}

describe('getPrDiff', () => {
  it('returns the raw unified diff string', async () => {
    const diff = 'diff --git a/file.txt b/file.txt\n+hello';
    const client = makeClient({ getPRDiff: vi.fn().mockResolvedValue(diff) });

    const result = await getPrDiff(client, { owner, repo, number: 42 });

    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe('text');
    expect(result.content[0].text).toBe(diff);
  });

  it('returns an error for a non-existent pull request', async () => {
    const client = makeClient({
      getPRDiff: vi.fn().mockRejectedValue(new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99.diff')),
    });

    const result = await getPrDiff(client, { owner, repo, number: 99 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });
});
