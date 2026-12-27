import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';

export const GET_REVIEW_EVIDENCE_NAME = 'get_review_evidence';

export const GET_REVIEW_EVIDENCE_DESCRIPTION =
  'Return the exact lines of a pull request snapshot for bounded ranges. Each request names a path, a 1-based line, an optional end_line and an optional side (new = head, default; old = merge-base). The response carries the snapshot identity (head_sha, merge_base, source_hash) and, per entry, the quoted lines and the content_sha256 of the whole file on the requested side. Read-only.';

/** Un request de evidencia (tope de 50 y de 400 líneas se validan en el dominio). */
const evidenceRequestSchema = z.object({
  path: z.string().min(1).describe('File path within the repository (relative, no `..`).'),
  line: z.number().int().positive().describe('First line to quote (1-based, inclusive).'),
  end_line: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Last line to quote (1-based, inclusive). Defaults to `line`.'),
  side: z
    .enum(['new', 'old'])
    .optional()
    .describe('Snapshot side: `new` (head, default) or `old` (merge-base).'),
});

export const getReviewEvidenceInputSchema = prIdentifierSchema.extend({
  requests: z
    .array(evidenceRequestSchema)
    .min(1)
    .describe('Evidence requests to resolve (1 to 50; each range up to 400 lines).'),
  expected_head_sha: z
    .string()
    .min(1)
    .optional()
    .describe('Expected head commit SHA. If provided and it does not match, the tool returns a validation error naming both shas.'),
  expected_source_hash: z
    .string()
    .min(1)
    .optional()
    .describe('Expected pack source hash. If provided and it does not match, the tool returns a validation error naming both hashes.'),
});

export type GetReviewEvidenceArgs = z.infer<typeof getReviewEvidenceInputSchema>;

export const getReviewEvidenceInputJsonSchema = zodToJsonSchema(getReviewEvidenceInputSchema, {
  $refStrategy: 'none',
});

export interface GetReviewEvidenceResult extends McpResult {}
