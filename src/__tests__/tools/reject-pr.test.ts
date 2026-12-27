import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { ReviewState } from '../../types/client.types.js';
import { NotFoundError } from '../../errors.js';
import { rejectPr } from '../../tools/reject-pr.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { rejectPR?: ReturnType<typeof vi.fn> } = {}) {
  return {
    rejectPR: methods.rejectPR ?? vi.fn(),
  } as unknown as Client;
}

describe('rejectPr', () => {
  it('rejects a PR with a body and returns the changes_requested state', async () => {
    const client = makeClient({
      rejectPR: vi.fn().mockResolvedValue({ state: ReviewState.RequestChanges }),
    });

    const result = await rejectPr(client, {
      owner,
      repo,
      number: 42,
      body: 'Needs more tests.',
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({ state: 'REQUEST_CHANGES' });
    expect(client.rejectPR).toHaveBeenCalledWith(owner, repo, 42, 'Needs more tests.');
  });

  it('rejects a PR without a body and returns the changes_requested state', async () => {
    const client = makeClient({
      rejectPR: vi.fn().mockResolvedValue({ state: ReviewState.RequestChanges }),
    });

    const result = await rejectPr(client, {
      owner,
      repo,
      number: 42,
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({ state: 'REQUEST_CHANGES' });
    expect(client.rejectPR).toHaveBeenCalledWith(owner, repo, 42, undefined);
  });

  it('returns an error for a non-existent PR', async () => {
    const client = makeClient({
      rejectPR: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99/reviews'),
      ),
    });

    const result = await rejectPr(client, {
      owner,
      repo,
      number: 99,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });
});
