import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';

export const GET_PR_DIFF_NAME = 'get_pr_diff';

export const GET_PR_DIFF_DESCRIPTION =
  'Get the raw unified diff of a pull request. Use this when the agent needs to see the actual code changes.';

export const getPrDiffInputSchema = prIdentifierSchema;

export type GetPrDiffArgs = z.infer<typeof getPrDiffInputSchema>;

export const getPrDiffInputJsonSchema = zodToJsonSchema(getPrDiffInputSchema, {
  $refStrategy: 'none',
});

export interface GetPrDiffResult extends McpResult {}
