import { Client } from '../client.js';
import { encode, decode, MAX_PAGE } from '../pagination.js';
import type { ListPrsArgs, ListPrsResult } from '../types/tools/list-prs.types.js';
import type { ApiPullRequest } from '../types/gitea.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * List pull requests for a Gitea repository.
 *
 * Use this tool when the agent needs to discover open/closed PRs or walk
 * through a large result set using opaque cursors.
 */
export async function listPrs(client: Client, args: ListPrsArgs): Promise<ListPrsResult> {
  try {
    const { page, limit } = decode(args.cursor);
    const rawItems = (await client.listPRs(args.owner, args.repo, args.state, { page, limit })) as unknown;
    const items = Array.isArray(rawItems) ? (rawItems as ApiPullRequest[]) : [];

    const prs = items.map((item) => ({
      number: Number(item.number),
      title: String(item.title ?? ''),
      author: String(item.user?.login ?? ''),
      state: String(item.state ?? ''),
      url: String(item.html_url ?? ''),
    }));

    const nextCursor = items.length === limit && page < MAX_PAGE ? encode(page + 1, limit) : undefined;

    const payload = nextCursor !== undefined ? { prs, next_cursor: nextCursor } : { prs };

    return ok(JSON.stringify(payload, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Repository ${args.owner}/${args.repo} not found.`,
    });
  }
}
