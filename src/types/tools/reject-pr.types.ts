import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema, bodyOptionalField } from '../pr.types.js';

export const REJECT_PR_NAME = 'reject_pr';

export const REJECT_PR_DESCRIPTION =
  'Submit a "request changes" review on a pull request in a Gitea repository, with an optional body explaining the rejection.';

export const rejectPrInputSchema = prIdentifierSchema.extend({
  body: bodyOptionalField,
});

export type RejectPrArgs = z.infer<typeof rejectPrInputSchema>;

export const rejectPrInputJsonSchema = zodToJsonSchema(rejectPrInputSchema, {
  $refStrategy: 'none',
});

export interface RejectPrResult extends McpResult {}
