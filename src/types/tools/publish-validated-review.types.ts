import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { McpResult } from '../mcp.types.js';
import { prIdentifierSchema } from '../pr.types.js';
import type {
  PublicationStatus,
  VerdictEvent,
  VerdictValue,
} from '../review.types.js';

export const PUBLISH_VALIDATED_REVIEW_NAME = 'publish_validated_review';

export const PUBLISH_VALIDATED_REVIEW_DESCRIPTION =
  'Validated publication path: builds the ReviewPack for the PR head (v1 or v2 matching the Review schema_version), validates the Review JSON with that identity and context, computes the verdict and event with the deterministic gate, renders the Markdown and publishes it. Never approves. The input cannot carry event, commit_id, worktree_path or publisher: the publisher identity comes from the authenticated token via GET /user, so the token needs the read:user scope. Idempotent per publication key (owner, repo, head sha, source/evidence identity, canonical Review, gate version, rendered body): the published body ends with an HTML marker <!-- tecolote-review:<key> --> and a repeated call returns already_published with the original review_id; a 5xx or timeout leaves state unknown without automatic retry and the next call reconciles against the PR reviews; force skips the stored entry and reconciliation and publishes a new review. A cached validated review is reused for the same source identity (owner, repo, head sha, source_hash or pack_hash, prompt_hash, model) and re-rendered with the current pack: its Verificación prose stays frozen with the source identity (reported as evidence_changed in reasons when only the evidence/CI changed), so use force to regenerate it. A v2 Review must carry the source_hash and evidence_hash of the pack at publish time; if CI changed since it was built, re-validate it.';

export const publishValidatedReviewInputSchema = prIdentifierSchema
  .extend({
    review: z.record(z.unknown()).describe('Review JSON to validate and publish (v1 or v2).'),
    run_checks: z
      .boolean()
      .optional()
      .describe('Run the policy analyzers/checks inside the isolated head worktree (default false).'),
    force: z
      .boolean()
      .optional()
      .describe('Skip idempotency: ignore the stored entry and reconciliation and publish a new review.'),
  })
  .strict();

export type PublishValidatedReviewArgs = z.infer<typeof publishValidatedReviewInputSchema>;

export const publishValidatedReviewInputJsonSchema = zodToJsonSchema(
  publishValidatedReviewInputSchema,
  { $refStrategy: 'none' },
);

export interface PublishValidatedReviewResult extends McpResult {}

/** Payload JSON que imprime la tool (siempre, salvo error de validación). */
export interface PublishValidatedReviewPayload {
  status: PublicationStatus;
  review_id?: number;
  state?: string;
  event?: VerdictEvent;
  verdict?: VerdictValue;
  idempotency_key?: string;
  source_hash?: string;
  evidence_hash?: string;
  reasons: string[];
}
