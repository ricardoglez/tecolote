import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema, bodyField } from '../pr.types.js';

export const COMMENT_PR_NAME = 'comment_pr';

export const COMMENT_PR_DESCRIPTION =
  'Add a top-level comment to a pull request in a Gitea repository.';

export const commentPrInputSchema = prIdentifierSchema.extend({
  body: bodyField,
});

export type CommentPrArgs = z.infer<typeof commentPrInputSchema>;

export const commentPrInputJsonSchema = zodToJsonSchema(commentPrInputSchema, {
  $refStrategy: 'none',
});

export interface CommentPrResult extends McpResult {}
