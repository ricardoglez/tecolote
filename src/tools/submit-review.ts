import { ValidationError } from '../errors.js';
import { Client } from '../client.js';
import { ReviewEvent } from '../types/client.types.js';
import type {
  SubmitReviewArgs,
  SubmitReviewPayload,
  SubmitReviewResult,
} from '../types/tools/submit-review.types.js';
import { ok, asToolError } from './tool-error.js';

const eventToEnum: Record<string, ReviewEvent> = {
  approve: ReviewEvent.Approve,
  request_changes: ReviewEvent.RequestChanges,
  comment: ReviewEvent.Comment,
};

/**
 * Submit a pull request review with an event, optional summary, and optional inline comments.
 *
 * This is the primary review tool — it replaces approve_pr, reject_pr, inline_comment,
 * and inline_suggestion with a single unified call that maps 1:1 to Gitea's
 * POST /pulls/{number}/reviews endpoint.
 */
export async function submitReview(client: Client, args: SubmitReviewArgs): Promise<SubmitReviewResult> {
  try {
    const event = eventToEnum[args.event];
    if (!event) {
      throw new ValidationError(`Invalid event: ${args.event}. Must be one of: approve, request_changes, comment.`);
    }

    const result = await client.submitReview({
      owner: args.owner,
      repo: args.repo,
      number: args.number,
      event,
      body: args.body,
      comments: args.comments?.map((c) => ({
        path: c.path,
        body: c.body,
        line: c.line,
        old_line: c.old_line,
        commit_id: c.commit_id,
      })),
      commit_id: args.commit_id,
    });

    const payload: SubmitReviewPayload = {
      id: result.id,
      state: result.state,
      html_url: result.html_url,
      comments: args.comments?.length ?? 0,
    };

    return ok(JSON.stringify(payload, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
