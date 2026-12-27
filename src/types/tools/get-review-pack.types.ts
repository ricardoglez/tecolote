import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';
import { PackVersion } from '../review.types.js';
import type { ReviewPackBuilder } from '../review.types.js';

export const GET_REVIEW_PACK_NAME = 'get_review_pack';

export const GET_REVIEW_PACK_DESCRIPTION =
  'Build a deterministic ReviewPack for a pull request: canonical diff with changed lines, OpenSpec requirements, CI snapshot, repository policy, and a stable pack hash (v1, default) or explicit source/evidence hashes (v2). Analyzers/checks (tsc, ast-grep, eslint, knip, dependency-cruiser and policy checks) are opt-in via run_checks. Read-only.';

export const getReviewPackInputSchema = prIdentifierSchema.extend({
  head_sha: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Expected head commit SHA. If provided and it does not match the pull request head, the tool returns a validation error naming both shas.',
    ),
  run_checks: z
    .boolean()
    .optional()
    .describe(
      'Explicitly run configured analyzers/checks inside the isolated worktree (default false).',
    ),
  pack_version: z
    .nativeEnum(PackVersion)
    .optional()
    .describe(
      'Pack version: v1 (default, returns pack_hash) or v2 (returns source_hash and evidence_hash instead of pack_hash).',
    ),
});

export type GetReviewPackArgs = z.infer<typeof getReviewPackInputSchema>;

export const getReviewPackInputJsonSchema = zodToJsonSchema(getReviewPackInputSchema, {
  $refStrategy: 'none',
});

export interface GetReviewPackResult extends McpResult {}

/**
 * Opciones que el composition root (`index.ts`) pasa a la tool `get_review_pack`.
 * El token y la URL base se resuelven ahí: la tool nunca lee `process.env`.
 */
export interface GetReviewPackOptions {
  builder?: ReviewPackBuilder;
  token?: string;
  source?: string;
  baseUrl?: string;
  /** Entorno para resolver `openspec`; lo inyecta el composition root. */
  env?: NodeJS.ProcessEnv;
}
