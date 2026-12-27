import { ValidationError } from '../errors.js';
import { normalizeEvidenceRequests, readEvidenceEntries } from '../review/evidence.js';
import {
  buildRepoSource,
  computeReviewSourceHashFromWorktree,
  extractPrSummary,
} from '../review/pack.js';
import { defaultReviewContext, withReviewLease } from '../review/context.js';
import type { GiteaReviewPort, ResolvedEvidenceRequest, ReviewContextLike } from '../types/review.types.js';
import type {
  GetReviewEvidenceArgs,
  GetReviewEvidenceResult,
} from '../types/tools/get-review-evidence.types.js';
import { asToolError, ok } from './tool-error.js';

/**
 * Return the exact lines of a pull request snapshot for bounded ranges
 * (read-only). Resolves the real head sha, guards `expected_head_sha` and
 * `expected_source_hash` mismatches, reconstructs el `source_hash` con una
 * ruta source-only (sin CI, CLI de openspec, analyzers ni símbolos) en un
 * worktree aislado y lee los blobs pedidos de git (new = head, old =
 * merge-base). Never writes to Gitea and never reads the caller checkout.
 */
export async function getReviewEvidence(
  client: GiteaReviewPort,
  args: GetReviewEvidenceArgs,
  deps: {
    /** Token para el clon; inyectado por el composition root (`index.ts`). */
    token?: string;
    /** URL base de respaldo si el port no expone `getBaseUrl()`. */
    baseUrl?: string;
    /** Fuente del repo (ruta local en tests); si falta se deriva de la URL base. */
    source?: string;
    /** Entorno para resolver `openspec`; lo inyecta el composition root. */
    env?: NodeJS.ProcessEnv;
    /** Contexto compartido de worktrees por head (F5 D5). */
    reviewContext?: ReviewContextLike;
  } = {},
): Promise<GetReviewEvidenceResult> {
  const { owner, repo, number, expected_head_sha, expected_source_hash } = args;

  let requests: ResolvedEvidenceRequest[];
  try {
    requests = normalizeEvidenceRequests(args.requests);
  } catch (error) {
    return asToolError(error) as GetReviewEvidenceResult;
  }

  let pr: unknown;
  try {
    pr = await client.getPR(owner, repo, number);
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${number} not found in ${owner}/${repo}.`,
    }) as GetReviewEvidenceResult;
  }

  const baseUrl =
    typeof client.getBaseUrl === 'function'
      ? client.getBaseUrl()
      : (deps.baseUrl ?? '');
  if (!deps.source && baseUrl.trim() === '') {
    return asToolError(
      new ValidationError(
        'baseUrl: the review port does not expose getBaseUrl() and no baseUrl was injected',
      ),
    ) as GetReviewEvidenceResult;
  }
  const source = deps.source ?? buildRepoSource(baseUrl, owner, repo);

  try {
    const summary = extractPrSummary(pr);

    if (expected_head_sha !== undefined && expected_head_sha !== summary.headSha) {
      return asToolError(
        new ValidationError(
          `head_sha mismatch: expected ${expected_head_sha}, actual head is ${summary.headSha}`,
        ),
      ) as GetReviewEvidenceResult;
    }

    return await withReviewLease(
      deps.reviewContext ?? defaultReviewContext,
      {
        owner,
        repo,
        headSha: summary.headSha,
        worktree: {
          source,
          baseSha: summary.baseSha,
          headSha: summary.headSha,
          token: deps.token,
          prNumber: number,
        },
      },
      async (ctx) => {
        const result = await computeReviewSourceHashFromWorktree({
          headDir: ctx.path,
          mergeBase: ctx.mergeBase,
          repo: `${owner}/${repo}`,
          prNumber: number,
          baseSha: summary.baseSha,
          headSha: summary.headSha,
        });

        if (expected_source_hash !== undefined && expected_source_hash !== result.source_hash) {
          return asToolError(
            new ValidationError(
              `source_hash mismatch: expected ${expected_source_hash}, computed is ${result.source_hash}`,
            ),
          ) as GetReviewEvidenceResult;
        }

        const evidence = await readEvidenceEntries({
          headDir: ctx.path,
          headSha: summary.headSha,
          mergeBase: ctx.mergeBase,
          requests,
        });

        return ok(
          JSON.stringify(
            {
              head_sha: summary.headSha,
              merge_base: ctx.mergeBase,
              source_hash: result.source_hash,
              evidence,
            },
            null,
            2,
          ),
        );
      },
    );
  } catch (error) {
    return asToolError(error) as GetReviewEvidenceResult;
  }
}
