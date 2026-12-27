import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';

export const APPROVE_PR_NAME = 'approve_pr';

export const APPROVE_PR_DESCRIPTION =
  'Submit an approving review on a pull request in a Gitea repository.';

export const approvePrInputSchema = prIdentifierSchema;

export type ApprovePrArgs = z.infer<typeof approvePrInputSchema>;

export const approvePrInputJsonSchema = zodToJsonSchema(approvePrInputSchema, {
  $refStrategy: 'none',
});

export interface ApprovePrResult extends McpResult {}
