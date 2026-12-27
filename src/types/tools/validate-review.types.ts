import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';
import type {
  AnyValidatedReview,
  DowngradeRecord,
  EvidenceValidation,
  Finding,
  FindingV2,
  VerdictEvent,
  VerdictValue,
} from '../review.types.js';

export const VALIDATE_REVIEW_NAME = 'validate_review';

export const VALIDATE_REVIEW_DESCRIPTION =
  'Validate a Review JSON against the deterministic review schema: verify every evidence entry against the head, downgrade unverified agent blockers, enforce tool-backed blocker rules, and return the computed verdict and event from the deterministic gate. Read-only.';

export const validateReviewInputSchema = prIdentifierSchema.extend({
  review: z.record(z.unknown()).describe('Review JSON to validate.'),
  author: z
    .string()
    .min(1)
    .optional()
    .describe('PR author; required when worktree_path is provided, otherwise taken from the PR (or "unknown" if absent).'),
  publisher: z
    .string()
    .min(1)
    .optional()
    .describe('Reviewing account that would publish; default "tecolote-review".'),
  worktree_path: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Existing local snapshot of the head; when omitted, an isolated temporary worktree is created from the PR and the review is checked against the real head and its reconstructed pack. With worktree_path the result is local-only and not publishable.',
    ),
  expected_head_sha: z
    .string()
    .min(1)
    .optional()
    .describe('Optional expected PR head sha; a mismatch is a tool error. Ignored (with a warning) when worktree_path is used.'),
  expected_pack_hash: z
    .string()
    .min(1)
    .optional()
    .describe('Optional expected pack_hash of the head pack; a mismatch is a tool error. Ignored (with a warning) when worktree_path is used.'),
});

export type ValidateReviewArgs = z.infer<typeof validateReviewInputSchema>;

export const validateReviewInputJsonSchema = zodToJsonSchema(validateReviewInputSchema, {
  $refStrategy: 'none',
});

export interface ValidateReviewResult extends McpResult {}

/** Campos extra del resultado que sólo aplican a la rama local (`worktree_path`). */
export interface ValidateReviewResultExtras {
  assurance?: 'local_only';
  publishable?: boolean;
  warnings?: string[];
}

/** Payload JSON que imprime la tool cuando el Review es válido. */
export interface ValidateReviewPayload extends ValidateReviewResultExtras {
  valid: true;
  verdict: VerdictValue | null;
  event: VerdictEvent | null;
  review: AnyValidatedReview | null;
  findings: Finding[] | FindingV2[];
  evidence: EvidenceValidation[];
  downgrades: DowngradeRecord[];
}
