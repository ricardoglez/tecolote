import { Client } from '../client.js';
import type { InlineSuggestionArgs, InlineSuggestionResult } from '../types/tools/inline-suggestion.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * [DEPRECATED] Use submit_review with comments[] instead.
 *
 * Add an inline code suggestion on a specific line of a file in a pull request.
 *
 * Use this tool when the agent wants to propose a concrete code change at a
 * specific location. The suggestion is rendered as a code block inside the
 * comment body.
 */
export async function inlineSuggestion(client: Client, args: InlineSuggestionArgs): Promise<InlineSuggestionResult> {
  const suggestionBody = `${args.body}\n\n\`\`\`suggestion\n${args.suggestion}\n\`\`\``;

  try {
    const comment = await client.inlineComment(
      args.owner,
      args.repo,
      args.number,
      suggestionBody,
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
