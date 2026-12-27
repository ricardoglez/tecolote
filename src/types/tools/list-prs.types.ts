import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { repoIdentifierSchema, stateField, cursorField } from '../pr.types.js';

export const LIST_PRS_NAME = 'list_prs';

export const LIST_PRS_DESCRIPTION =
  'List pull requests for a Gitea repository. Supports filtering by state (open, closed, all) and opaque cursor-based pagination.';

export const listPrsInputSchema = repoIdentifierSchema.extend({
  state: stateField,
  cursor: cursorField,
});

export type ListPrsArgs = z.infer<typeof listPrsInputSchema>;

export const listPrsInputJsonSchema = zodToJsonSchema(listPrsInputSchema, {
  $refStrategy: 'none',
});

export interface ListPrsResult extends McpResult {}
