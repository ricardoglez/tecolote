import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { repoIdentifierSchema, bodyOptionalField } from '../pr.types.js';

export const CREATE_PR_NAME = 'create_pr';

export const CREATE_PR_DESCRIPTION =
  'Create a new pull request in a Gitea repository with a title, head branch, base branch, and optional body.';

export const createPrInputSchema = repoIdentifierSchema.extend({
  title: z.string().min(1).describe('Pull request title.'),
  head: z.string().min(1).describe('Branch containing the changes.'),
  base: z.string().min(1).describe('Branch to merge the changes into.'),
  body: bodyOptionalField,
});

export type CreatePrArgs = z.infer<typeof createPrInputSchema>;

export const createPrInputJsonSchema = zodToJsonSchema(createPrInputSchema, {
  $refStrategy: 'none',
});

export interface CreatePrResult extends McpResult {}
