import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { bodyField, prIdentifierSchema } from '../pr.types.js';
import { commentIdField } from './comment-thread.types.js';

export const LIST_REVIEW_COMMENTS_NAME = 'list_review_comments';

export const LIST_REVIEW_COMMENTS_DESCRIPTION =
  'List the review threads of a pull request: each comment anchored to a file line, with its id, ' +
  'author, line, resolved flag and body. Use the ids with reply_comment to answer a thread or with ' +
  'resolve_comment to close it. Pass review_id to read a single review.';

export const REPLY_COMMENT_NAME = 'reply_comment';

export const REPLY_COMMENT_DESCRIPTION =
  'Reply inside an existing review thread of a pull request, anchored to the same file line as the ' +
  'comment you answer (POST /pulls/{index}/comments/{id}/replies). Use comment_pr for the PR ' +
  'timeline and submit_review to start a new thread. Do not retry blindly: each call creates a new ' +
  'reply.';

/** Review id, as returned by submit_review or list_review_comments. */
export const reviewIdField = z
  .number()
  .int()
  .positive()
  .describe('Review id to scope the listing to a single review.');

export const listReviewCommentsInputSchema = prIdentifierSchema.extend({
  review_id: reviewIdField.optional(),
});

export const replyCommentInputSchema = prIdentifierSchema.extend({
  comment_id: commentIdField,
  body: bodyField,
});

export type ListReviewCommentsArgs = z.infer<typeof listReviewCommentsInputSchema>;

export type ReplyCommentArgs = z.infer<typeof replyCommentInputSchema>;

export const listReviewCommentsInputJsonSchema = zodToJsonSchema(listReviewCommentsInputSchema, {
  $refStrategy: 'none',
});

export const replyCommentInputJsonSchema = zodToJsonSchema(replyCommentInputSchema, {
  $refStrategy: 'none',
});

/** One review thread as exposed to the consumer (raw Gitea fields mapped) */
export interface ReviewThreadEntry {
  id: number;
  /** Review the comment belongs to; group replies with their thread by (review_id, path, line) */
  review_id: number;
  path: string;
  /** New-side line; null on outdated comments or comments over the old side */
  line: number | null;
  author: string | null;
  resolved: boolean;
  created_at: string;
  body: string;
  url: string;
}

export interface ListReviewCommentsResult extends McpResult {}

export interface ReplyCommentResult extends McpResult {}
