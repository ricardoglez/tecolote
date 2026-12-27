import { Client } from '../client.js';
import type { CommentPrArgs, CommentPrResult } from '../types/tools/comment-pr.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Add a top-level comment to a pull request.
 *
 * Use this tool when the agent needs to leave review feedback or general
 * commentary on an existing PR.
 */
export async function commentPr(client: Client, args: CommentPrArgs): Promise<CommentPrResult> {
  try {
    const comment = await client.commentPR(args.owner, args.repo, args.number, args.body);

    return ok(JSON.stringify({ id: comment.id, url: comment.url }, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
