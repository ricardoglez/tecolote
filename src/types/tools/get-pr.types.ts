import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';

export const GET_PR_NAME = 'get_pr';

export const GET_PR_DESCRIPTION =
  'Get the full details of a single pull request by owner, repository, and PR number.';

export const getPrInputSchema = prIdentifierSchema;

export type GetPrArgs = z.infer<typeof getPrInputSchema>;

export const getPrInputJsonSchema = zodToJsonSchema(getPrInputSchema, {
  $refStrategy: 'none',
});

export interface GetPrResult extends McpResult {}
