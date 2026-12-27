import { ValidationError } from '../errors.js';
import { snapshotCi } from '../review/ci.js';
import { formatValidationErrors } from '../review/validation-errors.js';
import {
  buildRepoSource,
  buildReviewPackFromWorktree,
  extractPrSummary,
} from '../review/pack.js';
import { isV2ReviewInput, validateReview } from '../review/validate.js';
import { defaultReviewContext, withReviewLease } from '../review/context.js';
import {
  PackVersion,
  type GiteaReviewPort,
  type ReviewPack,
  type ReviewPackV2,
  type ReviewContextLike,
  type ReviewValidationOptions,
} from '../types/review.types.js';
import type {
  ValidateReviewArgs,
  ValidateReviewPayload,
  ValidateReviewResult,
  ValidateReviewResultExtras,
} from '../types/tools/validate-review.types.js';
import { asToolError, ok } from './tool-error.js';

/** Corre `validateReview` y traduce el reporte a un resultado MCP. */
async function runValidation(
  validate: typeof validateReview,
  review: unknown,
  options: ReviewValidationOptions,
  extras: ValidateReviewResultExtras = {},
): Promise<ValidateReviewResult> {
  const report = await validate(review, options);

  if (!report.valid) {
    return asToolError(
      new ValidationError(formatValidationErrors(report.errors)),
    ) as ValidateReviewResult;
  }

  const payload: ValidateReviewPayload = {
    valid: true,
    verdict: report.verdict?.value ?? null,
    event: report.event ?? report.verdict?.event ?? null,
    review: report.review,
    findings: report.findings,
    evidence: report.evidence,
    downgrades: report.downgrades,
  };
  if (extras.assurance !== undefined) {
    payload.assurance = extras.assurance;
  }
  if (extras.publishable !== undefined) {
    payload.publishable = extras.publishable;
  }
  if (extras.warnings && extras.warnings.length > 0) {
    payload.warnings = extras.warnings;
  }

  return ok(JSON.stringify(payload, null, 2));
}

/**
 * Validate a Review JSON against the deterministic review schema and return
 * the computed verdict/event. With `worktree_path` it never touches the
 * network and the result is marked `assurance: local_only`,
 * `publishable: false`; otherwise it checks out the PR head into a temporary
 * worktree, reconstructs the head ReviewPack (v1, or v2 when the Review is
 * `schema_version: "2"`) and validates the Review against the real head sha
 * and the matching identity (pack_hash in v1; source_hash/evidence_hash plus
 * the v2 context in v2).
 */
export async function validateReviewTool(
  client: GiteaReviewPort,
  args: ValidateReviewArgs,
  deps: {
    validate?: typeof validateReview;
    buildPack?: typeof buildReviewPackFromWorktree;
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
): Promise<ValidateReviewResult> {
  const { owner, repo, number, review, worktree_path } = args;
  const validate = deps.validate ?? validateReview;
  const buildPack = deps.buildPack ?? buildReviewPackFromWorktree;
  const publisher = args.publisher ?? 'tecolote-review';
  const v2 = isV2ReviewInput(review);

  if (worktree_path) {
    if (!args.author) {
      return asToolError(
        new ValidationError('author: required when worktree_path is provided'),
      ) as ValidateReviewResult;
    }
    const warnings: string[] = [];
    if (args.expected_head_sha !== undefined || args.expected_pack_hash !== undefined) {
      warnings.push(
        'identity checks do not apply to worktree_path: expected_head_sha/expected_pack_hash ignored',
      );
    }
    return runValidation(
      validate,
      review,
      {
        headDir: worktree_path,
        author: args.author,
        publisher,
      },
      { assurance: 'local_only', publishable: false, warnings },
    );
  }

  if (v2 && args.expected_pack_hash !== undefined) {
    return asToolError(
      new ValidationError(
        'expected_pack_hash: a schema_version "2" review has no pack_hash; use expected_head_sha',
      ),
    ) as ValidateReviewResult;
  }

  let pr: unknown;
  try {
    pr = await client.getPR(owner, repo, number);
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${number} not found in ${owner}/${repo}.`,
    }) as ValidateReviewResult;
  }

  const login = (pr as { user?: { login?: unknown } | null })?.user?.login;
  const author =
    args.author ?? (typeof login === 'string' && login.length > 0 ? login : 'unknown');

  const baseUrl =
    typeof client.getBaseUrl === 'function'
      ? client.getBaseUrl()
      : (deps.baseUrl ?? '');
  if (!deps.source && baseUrl.trim() === '') {
    return asToolError(
      new ValidationError(
        'baseUrl: the review port does not expose getBaseUrl() and no baseUrl was injected',
      ),
    ) as ValidateReviewResult;
  }
  const source = deps.source ?? buildRepoSource(baseUrl, owner, repo);

  try {
    const summary = extractPrSummary(pr);

    if (args.expected_head_sha !== undefined && args.expected_head_sha !== summary.headSha) {
      return asToolError(
        new ValidationError(
          `head_sha mismatch: expected ${args.expected_head_sha}, actual head is ${summary.headSha}`,
        ),
      ) as ValidateReviewResult;
    }

    const ci = await snapshotCi(client, owner, repo, summary.headSha);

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
        const packInput = {
          headDir: ctx.path,
          mergeBase: ctx.mergeBase,
          source,
          repo: `${owner}/${repo}`,
          prNumber: number,
          baseSha: summary.baseSha,
          headSha: summary.headSha,
          ci,
          token: deps.token,
          runChecks: false,
          env: deps.env,
        };
        const pack = v2
          ? await buildPack({ ...packInput, packVersion: PackVersion.V2 })
          : await buildPack(packInput);

        if (v2) {
          const packV2 = pack as ReviewPackV2;
          return runValidation(validate, review, {
            headDir: ctx.path,
            author,
            publisher,
            expectedHeadSha: summary.headSha,
            v2: {
              mergeBase: ctx.mergeBase,
              diagnostics: packV2.diagnostics,
              expectedSourceHash: packV2.source_hash,
              expectedEvidenceHash: packV2.evidence_hash,
            },
            pack: packV2,
          });
        }

        const packV1 = pack as ReviewPack;
        if (args.expected_pack_hash !== undefined && args.expected_pack_hash !== packV1.pack_hash) {
          return asToolError(
            new ValidationError(
              `pack_hash mismatch: expected ${args.expected_pack_hash}, head pack is ${packV1.pack_hash}`,
            ),
          ) as ValidateReviewResult;
        }

        return runValidation(validate, review, {
          headDir: ctx.path,
          author,
          publisher,
          expectedHeadSha: summary.headSha,
          expectedPackHash: packV1.pack_hash,
          pack: packV1,
        });
      },
    );
  } catch (error) {
    return asToolError(error) as ValidateReviewResult;
  }
}
