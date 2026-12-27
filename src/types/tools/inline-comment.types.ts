import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema, bodyField, pathField, lineField } from '../pr.types.js';

export const INLINE_COMMENT_NAME = 'inline_comment';

export const INLINE_COMMENT_DESCRIPTION =
  '[DEPRECATED] Use submit_review with comments[] instead. ' +
  'Add a comment on a specific line of a file within a pull request diff.';

export const inlineCommentInputSchema = prIdentifierSchema.extend({
  body: bodyField,
  path: pathField,
  line: lineField,
});

export type InlineCommentArgs = z.infer<typeof inlineCommentInputSchema>;

export const inlineCommentInputJsonSchema = zodToJsonSchema(inlineCommentInputSchema, {
  $refStrategy: 'none',
});

export interface InlineCommentResult extends McpResult {}
