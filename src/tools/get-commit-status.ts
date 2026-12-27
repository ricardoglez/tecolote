import { Client } from '../client.js';
import type { GetCommitStatusArgs, GetCommitStatusResult } from '../types/tools/commit-status.types.js';
import { ok, asToolError } from './tool-error.js';

/** Get the combined CI status for a commit SHA, branch, or tag. */
export async function getCommitStatus(
  client: Client,
  args: GetCommitStatusArgs,
): Promise<GetCommitStatusResult> {
  try {
    const combinedStatus = await client.getCommitStatus(args.owner, args.repo, args.ref);

    const payload = {
      ref: args.ref,
      sha: combinedStatus.sha,
      state: combinedStatus.state,
      total_count: combinedStatus.total_count,
      statuses: (combinedStatus.statuses ?? []).map((status) => ({
        context: status.context,
        status: status.status,
        description: status.description,
        target_url: status.target_url,
      })),
    };

    return ok(JSON.stringify(payload, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Commit ${args.ref} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
