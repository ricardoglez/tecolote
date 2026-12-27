import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema, bodyField, pathField, lineField } from '../pr.types.js';

export const INLINE_SUGGESTION_NAME = 'inline_suggestion';

export const INLINE_SUGGESTION_DESCRIPTION =
  '[DEPRECATED] Use submit_review with comments[] instead. ' +
  'Add an inline code suggestion on a specific line of a file within a pull request diff.';

export const inlineSuggestionInputSchema = prIdentifierSchema.extend({
  body: bodyField,
  path: pathField,
  line: lineField,
  suggestion: z.string().min(1).describe('Suggested code to replace the target line.'),
});

export type InlineSuggestionArgs = z.infer<typeof inlineSuggestionInputSchema>;

export const inlineSuggestionInputJsonSchema = zodToJsonSchema(inlineSuggestionInputSchema, {
  $refStrategy: 'none',
});

export interface InlineSuggestionResult extends McpResult {}
