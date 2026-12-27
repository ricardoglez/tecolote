import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError, PermissionError } from '../../errors.js';
import { getCommitStatus } from '../../tools/get-commit-status.js';
import { getCommitStatusInputSchema } from '../../types/tools/commit-status.types.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { getCommitStatus?: ReturnType<typeof vi.fn> } = {}) {
  return {
    getCommitStatus: methods.getCommitStatus ?? vi.fn(),
  } as unknown as Client;
}

describe('getCommitStatus', () => {
  it('returns the normalized combined status and preserves the requested ref', async () => {
    const getCommitStatusMock = vi.fn().mockResolvedValue({
      sha: '0123456789abcdef0123456789abcdef01234567',
      state: 'success',
      total_count: 1,
      statuses: [
        {
          id: 99,
          context: 'CI / typecheck + tests + build (push)',
          status: 'success',
          description: 'Successful in 20s',
          target_url: '/octo/test-repo/actions/runs/439/jobs/1284',
          creator: { login: 'gitea-actions' },
          created_at: '2026-12-14T10:00:00Z',
          updated_at: '2026-12-14T10:00:20Z',
        },
      ],
      repository: { id: 1, name: repo },
      commit_url: 'https://gitea.example.com/api/v1/repos/octo/test-repo/git/commits/0123456',
      url: 'https://gitea.example.com/api/v1/repos/octo/test-repo/commits/main/status',
    });
    const client = makeClient({ getCommitStatus: getCommitStatusMock });

    const result = await getCommitStatus(client, { owner, repo, ref: 'main' });

    expect(getCommitStatusMock).toHaveBeenCalledWith(owner, repo, 'main');
    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toEqual({
      ref: 'main',
      sha: '0123456789abcdef0123456789abcdef01234567',
      state: 'success',
      total_count: 1,
      statuses: [
        {
          context: 'CI / typecheck + tests + build (push)',
          status: 'success',
          description: 'Successful in 20s',
          target_url: '/octo/test-repo/actions/runs/439/jobs/1284',
        },
      ],
    });
  });

  it('returns a successful empty result when the commit has no statuses', async () => {
    const client = makeClient({
      getCommitStatus: vi.fn().mockResolvedValue({
        sha: '0123456789abcdef0123456789abcdef01234567',
        state: 'pending',
        total_count: 0,
        statuses: [],
      }),
    });

    const result = await getCommitStatus(client, { owner, repo, ref: 'abc123' });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      ref: 'abc123',
      sha: '0123456789abcdef0123456789abcdef01234567',
      state: 'pending',
      total_count: 0,
      statuses: [],
    });
  });

  it('normalizes null statuses to an empty array when the commit has no checks', async () => {
    const client = makeClient({
      getCommitStatus: vi.fn().mockResolvedValue({
        sha: '0123456789abcdef0123456789abcdef01234567',
        state: 'pending',
        total_count: 0,
        statuses: null,
      }),
    });

    const result = await getCommitStatus(client, { owner, repo, ref: 'abc123' });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      ref: 'abc123',
      sha: '0123456789abcdef0123456789abcdef01234567',
      state: 'pending',
      total_count: 0,
      statuses: [],
    });
  });

  it('returns a not-found error naming the ref and repository', async () => {
    const client = makeClient({
      getCommitStatus: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/commits/missing/status'),
      ),
    });

    const result = await getCommitStatus(client, { owner, repo, ref: 'missing' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('missing');
    expect(result.content[0].text).toContain(`${owner}/${repo}`);
  });

  it('surfaces permission errors', async () => {
    const client = makeClient({
      getCommitStatus: vi.fn().mockRejectedValue(
        new PermissionError('missing scope read:repository'),
      ),
    });

    const result = await getCommitStatus(client, { owner, repo, ref: 'main' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('You do not have permission');
    expect(result.content[0].text).toContain('read:repository');
  });

  it('rejects an empty or missing ref in the input schema', () => {
    expect(getCommitStatusInputSchema.safeParse({ owner, repo, ref: '' }).success).toBe(false);
    expect(getCommitStatusInputSchema.safeParse({ owner, repo }).success).toBe(false);
  });
});
