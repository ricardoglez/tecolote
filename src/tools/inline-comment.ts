import { Client } from '../client.js';
import { ValidationError } from '../errors.js';
import type { InlineCommentArgs, InlineCommentResult } from '../types/tools/inline-comment.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * [DEPRECATED] Use submit_review with comments[] instead.
 *
 * Add an inline comment on a specific line of a file in a pull request.
 *
 * Use this tool when the agent needs to comment on a particular code location
 * rather than leaving a general top-level review comment.
 */
export async function inlineComment(client: Client, args: InlineCommentArgs): Promise<InlineCommentResult> {
  if (!args.path) {
    throw new ValidationError('path is required');
  }
  if (args.line === undefined || args.line === null) {
    throw new ValidationError('line is required');
  }

  try {
    const comment = await client.inlineComment(
      args.owner,
      args.repo,
      args.number,
      args.body,
      args.path,
      args.line,
    );

    const payload = {
      id: comment.review_id,
      review_id: comment.review_id,
      comment_id: comment.comment_id,
      ...(comment.warning !== undefined && { warning: comment.warning }),
    };

    return ok(JSON.stringify(payload, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
