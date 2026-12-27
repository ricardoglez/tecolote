import { Client } from '../client.js';
import type { RejectPrArgs, RejectPrResult } from '../types/tools/reject-pr.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Submit a "request changes" review on a pull request.
 *
 * Use this tool when the agent wants to request changes on a pull request,
 * optionally providing a body that explains the required changes.
 */
export async function rejectPr(client: Client, args: RejectPrArgs): Promise<RejectPrResult> {
  try {
    const review = await client.rejectPR(args.owner, args.repo, args.number, args.body);

    return ok(JSON.stringify({ state: review.state }, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
