import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError, TimeoutError } from '../../errors.js';
import { listPrs } from '../../tools/list-prs.js';
import { decode, encode, MAX_PAGE } from '../../pagination.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));
vi.mock('../../pagination.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../pagination.js')>();
  return { ...actual, decode: vi.fn(actual.decode) };
});

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { listPRs?: ReturnType<typeof vi.fn> } = {}) {
  return {
    listPRs: methods.listPRs ?? vi.fn(),
  } as unknown as Client;
}

function makePR(number: number, title: string) {
  return {
    number,
    title,
    state: 'open',
    user: { login: `author-${number}` },
    html_url: `https://gitea.example.com/${owner}/${repo}/pulls/${number}`,
  };
}

describe('listPrs', () => {
  it('returns a formatted list of pull requests', async () => {
    const client = makeClient({
      listPRs: vi.fn().mockResolvedValue([makePR(1, 'Fix bug'), makePR(2, 'Add feature')]),
    });

    const result = await listPrs(client, { owner, repo });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.prs).toHaveLength(2);
    expect(parsed.prs[0]).toEqual({
      number: 1,
      title: 'Fix bug',
      author: 'author-1',
      state: 'open',
      url: `https://gitea.example.com/${owner}/${repo}/pulls/1`,
    });
  });

  it('handles an empty repository', async () => {
    const client = makeClient({ listPRs: vi.fn().mockResolvedValue([]) });

    const result = await listPrs(client, { owner, repo });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.prs).toEqual([]);
    expect(parsed.next_cursor).toBeUndefined();
  });

  it('returns a next_cursor when the page is full', async () => {
    const items = Array.from({ length: 30 }, (_, i) => makePR(i + 1, `PR ${i + 1}`));
    const client = makeClient({ listPRs: vi.fn().mockResolvedValue(items) });

    const result = await listPrs(client, { owner, repo });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.prs).toHaveLength(30);
    expect(parsed.next_cursor).toBe(encode(2, 30));
  });

  it('no emite next_cursor al llegar a MAX_PAGE aunque la página venga llena', async () => {
    const items = Array.from({ length: 30 }, (_, i) => makePR(i + 1, `PR ${i + 1}`));
    const client = makeClient({ listPRs: vi.fn().mockResolvedValue(items) });

    const result = await listPrs(client, { owner, repo, cursor: encode(MAX_PAGE, 30) });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.prs).toHaveLength(30);
    expect(parsed.next_cursor).toBeUndefined();
  });

  it('paginates using a provided cursor', async () => {
    const cursor = encode(2, 30);
    const listPRsMock = vi.fn().mockResolvedValue([makePR(31, 'PR 31')]);
    const client = makeClient({ listPRs: listPRsMock });

    await listPrs(client, { owner, repo, cursor });

    expect(listPRsMock).toHaveBeenCalledWith(owner, repo, undefined, { page: 2, limit: 30 });
  });

  it('decodifica el cursor una sola vez y lo pasa resuelto al cliente', async () => {
    const decodeMock = vi.mocked(decode);
    decodeMock.mockClear();

    const listPRsMock = vi.fn().mockResolvedValue([makePR(31, 'PR 31')]);
    const client = makeClient({ listPRs: listPRsMock });

    const cursor = encode(2, 30);
    await listPrs(client, { owner, repo, cursor });

    expect(decodeMock).toHaveBeenCalledTimes(1);
    expect(decodeMock).toHaveBeenCalledWith(cursor);
    expect(listPRsMock).toHaveBeenCalledWith(owner, repo, undefined, { page: 2, limit: 30 });
  });

  it('passes the state filter to the client', async () => {
    const listPRsMock = vi.fn().mockResolvedValue([]);
    const client = makeClient({ listPRs: listPRsMock });

    await listPrs(client, { owner, repo, state: 'closed' });

    expect(listPRsMock).toHaveBeenCalledWith(owner, repo, 'closed', { page: 1, limit: 30 });
  });

  it('returns an error for an invalid repository', async () => {
    const client = makeClient({
      listPRs: vi.fn().mockRejectedValue(new NotFoundError('https://gitea.example.com/api/v1/repos/octo/missing/pulls')),
    });

    const result = await listPrs(client, { owner: repo, repo: 'missing' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
  });

  it('muestra el mensaje del spec cuando la petición expira', async () => {
    const client = makeClient({
      listPRs: vi.fn().mockRejectedValue(
        new TimeoutError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls', 30),
      ),
    });

    const result = await listPrs(client, { owner, repo });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'Request to Gitea at https://gitea.example.com/api/v1/repos/octo/test-repo/pulls timed out after 30s.',
    );
  });
});
