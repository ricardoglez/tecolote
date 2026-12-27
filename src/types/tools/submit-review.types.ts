import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { ReviewState } from '../client.types.js';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema, bodyOptionalField } from '../pr.types.js';

export const SUBMIT_REVIEW_NAME = 'submit_review';

export const SUBMIT_REVIEW_DESCRIPTION =
  'Low-level primitive: submits a review exactly as given and does NOT run the review gate, ' +
  'validate a Review JSON or compute the verdict (use publish_validated_review for the ' +
  'validated, idempotent path). ' +
  'Submit a pull request review with an event (approve, request_changes, or comment), ' +
  'an optional summary body, and optional inline code comments. ' +
  'Use this for approving, requesting changes, or leaving inline feedback in one call. ' +
  'For a simple timeline comment (no review), use comment_pr instead.';

const commentSchema = z.object({
  path: z.string().min(1).describe('File path relative to repo root.'),
  body: z.string().min(1).describe('Comment body text.'),
  line: z.number().int().positive().optional().describe('Line number in the new version of the file.'),
  old_line: z.number().int().positive().optional().describe('Line number in the old version of the file (left side of diff).'),
  commit_id: z.string().optional().describe('Commit SHA to associate the comment with.'),
});

/**
 * Gitea rechaza un comentario de review sin ancla positiva (`new_position` u
 * `old_position`): el 422 llega después del round trip y sin decir cuál de los
 * comentarios está mal, así que se valida aquí y se nombra el que falta.
 */
const inlineCommentsSchema = z
  .array(commentSchema)
  .superRefine((comments, ctx) => {
    comments.forEach((comment, index) => {
      if (comment.line === undefined && comment.old_line === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index],
          message:
            `Comment ${index + 1} on "${comment.path}" needs "line" or "old_line": ` +
            'Gitea requires a positive new_position or old_position to anchor it.',
        });
      }
    });
  })
  .describe('Inline code comments to include in the review.');

export const submitReviewInputSchema = prIdentifierSchema.extend({
  event: z.enum(['approve', 'request_changes', 'comment']).describe(
    'Review event type: approve (APPROVED), request_changes (REQUEST_CHANGES), or comment (COMMENT).',
  ),
  body: bodyOptionalField,
  comments: inlineCommentsSchema.optional(),
  commit_id: z.string().optional().describe('Commit SHA of the head branch (auto-resolved by Gitea if omitted).'),
});

export type SubmitReviewArgs = z.infer<typeof submitReviewInputSchema>;

export const submitReviewInputJsonSchema = zodToJsonSchema(submitReviewInputSchema, {
  $refStrategy: 'none',
});

export interface SubmitReviewResult extends McpResult {}

/** Payload JSON que imprime `submit_review`: la review creada y su forma pública. */
export interface SubmitReviewPayload {
  id: number;
  state: ReviewState;
  html_url: string;
  comments: number;
}
