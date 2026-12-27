import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema, prStateField } from '../pr.types.js';

export const UPDATE_PR_NAME = 'update_pr';

export const UPDATE_PR_DESCRIPTION =
  'Update the title, body or state of an existing pull request in a Gitea repository. Provide at least one field; omitted fields are left unchanged, and an empty body clears the description.';

export const updatePrInputSchema = prIdentifierSchema.extend({
  title: z.string().min(1).optional().describe('New pull request title.'),
  body: z
    .string()
    .optional()
    .describe('New pull request body. Pass an empty string to clear it; omit it to leave it unchanged.'),
  state: prStateField,
});

export type UpdatePrArgs = z.infer<typeof updatePrInputSchema>;

export const updatePrInputJsonSchema = zodToJsonSchema(updatePrInputSchema, {
  $refStrategy: 'none',
});

export interface UpdatePrResult extends McpResult {}
