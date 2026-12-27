import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError, ValidationError } from '../../errors.js';
import { updatePr } from '../../tools/update-pr.js';
import { PrState } from '../../types/pr.types.js';
import { updatePrInputSchema } from '../../types/tools/update-pr.types.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { updatePR?: ReturnType<typeof vi.fn> } = {}) {
  return {
    updatePR: methods.updatePR ?? vi.fn(),
  } as unknown as Client;
}

function makeUpdatedPr(state: PrState = PrState.Open) {
  return {
    number: 42,
    title: 'Updated title',
    state,
    html_url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
  };
}

describe('PrState', () => {
  it('contains exactly open and closed', () => {
    expect(PrState.Open).toBe('open');
    expect(PrState.Closed).toBe('closed');
    expect(Object.values(PrState)).toEqual(['open', 'closed']);
  });
});

describe('updatePrInputSchema', () => {
  it('rejects the list-only state filter "all"', () => {
    const result = updatePrInputSchema.safeParse({ owner, repo, number: 42, state: 'all' });

    expect(result.success).toBe(false);
  });

  it('rejects an empty title', () => {
    const result = updatePrInputSchema.safeParse({ owner, repo, number: 42, title: '' });

    expect(result.success).toBe(false);
  });

  it('accepts an empty body to clear the description', () => {
    const result = updatePrInputSchema.safeParse({ owner, repo, number: 42, body: '' });

    expect(result.success).toBe(true);
  });
});

describe('updatePr', () => {
  it('updates only the body and returns number, title, state and URL', async () => {
    const updatePR = vi.fn().mockResolvedValue(makeUpdatedPr());
    const client = makeClient({ updatePR });

    const result = await updatePr(client, {
      owner,
      repo,
      number: 42,
      body: 'Nueva descripción',
    });

    expect(updatePR).toHaveBeenCalledWith(owner, repo, 42, { body: 'Nueva descripción' });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      number: 42,
      title: 'Updated title',
      state: 'open',
      url: `https://gitea.example.com/${owner}/${repo}/pulls/42`,
    });
  });

  it('passes title and body to the client together', async () => {
    const updatePR = vi.fn().mockResolvedValue(makeUpdatedPr());
    const client = makeClient({ updatePR });

    await updatePr(client, {
      owner,
      repo,
      number: 42,
      title: 'Updated title',
      body: 'Nueva descripción',
    });

    expect(updatePR).toHaveBeenCalledWith(owner, repo, 42, {
      title: 'Updated title',
      body: 'Nueva descripción',
    });
  });

  it('closes a pull request by delegating state closed', async () => {
    const updatePR = vi.fn().mockResolvedValue(makeUpdatedPr(PrState.Closed));
    const client = makeClient({ updatePR });

    const result = await updatePr(client, {
      owner,
      repo,
      number: 42,
      state: PrState.Closed,
    });

    expect(updatePR).toHaveBeenCalledWith(owner, repo, 42, { state: 'closed' });
    expect(JSON.parse(result.content[0].text).state).toBe('closed');
  });

  it('throws a validation error without editable fields and does not call the client', async () => {
    const updatePR = vi.fn();
    const client = makeClient({ updatePR });

    await expect(updatePr(client, { owner, repo, number: 42 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(updatePR).not.toHaveBeenCalled();
  });

  it('translates a missing PR into a tool error mentioning the number', async () => {
    const client = makeClient({
      updatePR: vi.fn().mockRejectedValue(
        new NotFoundError(`https://gitea.example.com/api/v1/repos/${owner}/${repo}/pulls/42`),
      ),
    });

    const result = await updatePr(client, {
      owner,
      repo,
      number: 42,
      title: 'Updated title',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#42');
  });
});
