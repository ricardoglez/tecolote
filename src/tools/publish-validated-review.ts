import { runReviewPipeline } from '../review/pipeline.js';
import type {
  PublicationResult,
  ReviewPipelineClient,
  ReviewPipelineDeps,
} from '../types/review.types.js';
import type {
  PublishValidatedReviewArgs,
  PublishValidatedReviewPayload,
  PublishValidatedReviewResult,
} from '../types/tools/publish-validated-review.types.js';
import { asToolError, ok } from './tool-error.js';

/** Proyecta el resultado del pipeline al payload publicado por la tool. */
function toPayload(result: PublicationResult): PublishValidatedReviewPayload {
  const payload: PublishValidatedReviewPayload = {
    status: result.status,
    reasons: result.reasons,
  };
  if (result.review_id !== undefined) {
    payload.review_id = result.review_id;
  }
  if (result.state !== undefined) {
    payload.state = result.state;
  }
  if (result.event !== undefined) {
    payload.event = result.event;
  }
  if (result.verdict !== undefined) {
    payload.verdict = result.verdict;
  }
  if (result.idempotency_key !== undefined) {
    payload.idempotency_key = result.idempotency_key;
  }
  if (result.source_hash !== undefined) {
    payload.source_hash = result.source_hash;
  }
  if (result.evidence_hash !== undefined) {
    payload.evidence_hash = result.evidence_hash;
  }
  return payload;
}

/**
 * Publicación validada: el único camino de publicación desde MCP que pasa por
 * `validateReview` + gate + render. El evento publicado es el de la gate
 * (nunca `approve`) y el `publisher` es la identidad del token (`GET /user`).
 */
export async function publishValidatedReview(
  client: ReviewPipelineClient,
  args: PublishValidatedReviewArgs,
  deps: Partial<ReviewPipelineDeps> = {},
): Promise<PublishValidatedReviewResult> {
  try {
    const result = await runReviewPipeline(
      { ...deps, client },
      {
        owner: args.owner,
        repo: args.repo,
        number: args.number,
        review: args.review,
        runChecks: args.run_checks ?? false,
        force: args.force ?? false,
      },
    );
    return ok(JSON.stringify(toPayload(result), null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    }) as PublishValidatedReviewResult;
  }
}
