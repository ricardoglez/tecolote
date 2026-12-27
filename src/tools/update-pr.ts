import { Client } from '../client.js';
import { ValidationError } from '../errors.js';
import type { UpdatePrFields } from '../types/client.types.js';
import type { UpdatePrArgs, UpdatePrResult } from '../types/tools/update-pr.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Update the mutable fields of an existing pull request.
 *
 * Use this tool to correct a PR title or description, or to close/reopen it,
 * without losing the existing reviews and discussion.
 */
export async function updatePr(client: Client, args: UpdatePrArgs): Promise<UpdatePrResult> {
  const fields: UpdatePrFields = {};
  if (args.title !== undefined) {
    fields.title = args.title;
  }
  if (args.body !== undefined) {
    fields.body = args.body;
  }
  if (args.state !== undefined) {
    fields.state = args.state;
  }

  if (Object.keys(fields).length === 0) {
    throw new ValidationError('Missing required fields: at least one of title, body, state');
  }

  try {
    const pr = await client.updatePR(args.owner, args.repo, args.number, fields);

    return ok(
      JSON.stringify(
        { number: pr.number, title: pr.title, state: pr.state, url: pr.html_url },
        null,
        2,
      ),
    );
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
