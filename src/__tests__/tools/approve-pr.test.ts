import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { ReviewState } from '../../types/client.types.js';
import { NotFoundError } from '../../errors.js';
import { approvePr } from '../../tools/approve-pr.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { approvePR?: ReturnType<typeof vi.fn> } = {}) {
  return {
    approvePR: methods.approvePR ?? vi.fn(),
  } as unknown as Client;
}

describe('approvePr', () => {
  it('approves a PR and returns the approved state', async () => {
    const client = makeClient({
      approvePR: vi.fn().mockResolvedValue({ state: ReviewState.Approved }),
    });

    const result = await approvePr(client, {
      owner,
      repo,
      number: 42,
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({ state: 'APPROVED' });
    expect(client.approvePR).toHaveBeenCalledWith(owner, repo, 42);
  });

  it('returns an error for a non-existent PR', async () => {
    const client = makeClient({
      approvePR: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99/reviews'),
      ),
    });

    const result = await approvePr(client, {
      owner,
      repo,
      number: 99,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });

  it('translates API errors to tool errors', async () => {
    const client = makeClient({
      approvePR: vi.fn().mockRejectedValue(new Error('Network failure')),
    });

    const result = await approvePr(client, {
      owner,
      repo,
      number: 42,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Network failure');
  });
});
