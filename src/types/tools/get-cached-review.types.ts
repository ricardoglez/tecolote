import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';
import { ReviewSchemaVersion } from '../review.types.js';
import type { ReviewCache } from '../review.types.js';

export const GET_CACHED_REVIEW_NAME = 'get_cached_review';

export const GET_CACHED_REVIEW_DESCRIPTION =
  'Read-only lookup of the validated review cache of this process by PR head (owner, repo, head_sha): it only reads the PR head and the in-memory cache, never builds a pack, publishes, comments or calls an LLM. A hit returns the validated review with its rendered Markdown, evidence and downgrades; a miss is a normal result (status "miss" with a reason), never a tool error.';

export const getCachedReviewInputSchema = prIdentifierSchema.extend({
  schema_version: z
    .nativeEnum(ReviewSchemaVersion)
    .optional()
    .describe("Review schema version: \"1\" (default, v1 pack_hash) or \"2\" (v2 source_hash + evidence_hash)."),
  prompt_hash: z
    .string()
    .min(1)
    .optional()
    .describe('Prompt hash of the validated review. When omitted together with model_id, the latest cached key for the source is used.'),
  model_id: z
    .string()
    .min(1)
    .optional()
    .describe('Model id of the validated review. When omitted together with prompt_hash, the latest cached key for the source is used.'),
  force: z
    .boolean()
    .optional()
    .describe('Treat the lookup as a miss with reason "force" without consulting the cache.'),
});

export type GetCachedReviewArgs = z.infer<typeof getCachedReviewInputSchema>;

export const getCachedReviewInputJsonSchema = zodToJsonSchema(getCachedReviewInputSchema, {
  $refStrategy: 'none',
});

export interface GetCachedReviewResult extends McpResult {}

/** Opciones de la tool `get_cached_review` (la tool no lee `process.env` ni construye packs). */
export interface GetCachedReviewOptions {
  /** Caché a consultar; por defecto la compartida del proceso (`defaultReviewCache`). */
  cache?: ReviewCache;
}
