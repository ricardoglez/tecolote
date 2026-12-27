import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { repoIdentifierSchema } from '../pr.types.js';

export const GET_COMMIT_STATUS_NAME = 'get_commit_status';

export const GET_COMMIT_STATUS_DESCRIPTION =
  'Get the combined CI status of a commit, branch, or tag, including each check.';

export const getCommitStatusInputSchema = repoIdentifierSchema.extend({
  ref: z.string().min(1).describe('Commit SHA (short or full), branch name, or tag name.'),
});

export type GetCommitStatusArgs = z.infer<typeof getCommitStatusInputSchema>;

export const getCommitStatusInputJsonSchema = zodToJsonSchema(getCommitStatusInputSchema, {
  $refStrategy: 'none',
});

export interface GetCommitStatusResult extends McpResult {}
