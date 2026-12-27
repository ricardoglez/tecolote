import { Client } from '../client.js';
import type { GetPrArgs, GetPrResult } from '../types/tools/get-pr.types.js';
import type { ApiPullRequest } from '../types/gitea.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Get the full details of a single pull request.
 *
 * Use this tool when the agent needs to know a PR's title, body, state,
 * branches, author, or URL before deciding on the next action.
 */
export async function getPr(client: Client, args: GetPrArgs): Promise<GetPrResult> {
  try {
    const pr = (await client.getPR(args.owner, args.repo, args.number)) as ApiPullRequest;

    const payload = {
      number: Number(pr.number),
      title: String(pr.title ?? ''),
      body: String(pr.body ?? ''),
      author: String(pr.user?.login ?? ''),
      state: String(pr.state ?? ''),
      base: String(pr.base?.ref ?? ''),
      head: String(pr.head?.ref ?? ''),
      url: String(pr.html_url ?? ''),
    };

    return ok(JSON.stringify(payload, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
