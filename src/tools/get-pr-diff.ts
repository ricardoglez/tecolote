import { Client } from '../client.js';
import type { GetPrDiffArgs, GetPrDiffResult } from '../types/tools/get-pr-diff.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Get the raw unified diff of a pull request.
 *
 * Use this tool when the agent needs to inspect the actual code changes,
 * for example to review a PR or to understand what files were modified.
 */
export async function getPrDiff(client: Client, args: GetPrDiffArgs): Promise<GetPrDiffResult> {
  try {
    const diff = await client.getPRDiff(args.owner, args.repo, args.number);
    return ok(diff);
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
