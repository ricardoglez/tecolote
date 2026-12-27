import { buildPack } from '../review/pack-service.js';
import type { ReviewPackBuilder, ReviewPackClient } from '../types/review.types.js';
import type {
  GetReviewPackArgs,
  GetReviewPackOptions,
  GetReviewPackResult,
} from '../types/tools/get-review-pack.types.js';
import { asToolError, ok } from './tool-error.js';

/**
 * Build the deterministic ReviewPack for a pull request (read-only). Resolves
 * the real head sha, guards against a `head_sha` mismatch, snapshots CI, and
 * assembles the pack from an isolated temporary worktree. Never writes to
 * Gitea or the caller checkout.
 */
export async function getReviewPack(
  client: ReviewPackClient,
  args: GetReviewPackArgs,
  options: ReviewPackBuilder | GetReviewPackOptions = {},
): Promise<GetReviewPackResult> {
  const { owner, repo, number, head_sha, run_checks, pack_version } = args;
  const opts: GetReviewPackOptions = typeof options === 'function' ? { builder: options } : options;

  try {
    const pack = await buildPack(
      {
        owner,
        repo,
        number,
        headSha: head_sha,
        runChecks: run_checks,
        packVersion: pack_version,
        token: opts.token,
        source: opts.source,
        baseUrl: opts.baseUrl,
        env: opts.env,
      },
      { client, builder: opts.builder },
    );
    return ok(JSON.stringify(pack, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${number} not found in ${owner}/${repo}.`,
    }) as GetReviewPackResult;
  }
}
