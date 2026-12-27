import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { repoIdentifierSchema } from '../pr.types.js';

export const RESOLVE_COMMENT_NAME = 'resolve_comment';

export const RESOLVE_COMMENT_DESCRIPTION =
  'Resolve a review comment thread on a pull request. Only comments anchored to a file line can be ' +
  'resolved (the ones created by submit_review comments[] or inline_comment); a comment_pr has no ' +
  'thread state.';

export const UNRESOLVE_COMMENT_NAME = 'unresolve_comment';

export const UNRESOLVE_COMMENT_DESCRIPTION =
  'Reopen a previously resolved review comment thread on a pull request.';

/** Review comment id, as returned by submit_review / the inline tools. */
export const commentIdField = z
  .number()
  .int()
  .positive()
  .describe('Review comment id, as returned by submit_review or an inline comment.');

export const commentThreadSchema = repoIdentifierSchema.extend({
  comment_id: commentIdField,
});

export type CommentThreadArgs = z.infer<typeof commentThreadSchema>;

export const commentThreadInputJsonSchema = zodToJsonSchema(commentThreadSchema, {
  $refStrategy: 'none',
});

export interface CommentThreadResult extends McpResult {}
