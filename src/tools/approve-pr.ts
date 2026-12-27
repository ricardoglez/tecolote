import { Client } from '../client.js';
import type { ApprovePrArgs, ApprovePrResult } from '../types/tools/approve-pr.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Submit an approving review on a pull request.
 *
 * Use this tool when the agent wants to mark a pull request as approved.
 */
export async function approvePr(client: Client, args: ApprovePrArgs): Promise<ApprovePrResult> {
  try {
    const review = await client.approvePR(args.owner, args.repo, args.number);

    return ok(JSON.stringify({ state: review.state }, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
