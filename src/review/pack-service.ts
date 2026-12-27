import { ValidationError } from '../errors.js';
import { buildCiSnapshot, ciUnavailable } from './ci.js';
import { buildRepoSource, buildReviewPack, extractPrSummary } from './pack.js';
import type { BuildPackDeps, BuildPackQuery, PackBuildResult } from '../types/review-service.types.js';

/**
 * Construye el ReviewPack determinista de un pull request: resuelve el head real,
 * valida el `head_sha` esperado, toma el snapshot de CI y delega el armado del
 * pack al builder sobre un worktree aislado. Es el único camino que comparten la
 * tool MCP y el CLI; los errores tipados (`NotFoundError`, `ValidationError`, …)
 * suben tal cual para que cada adaptador los traduzca a su superficie.
 */
export async function buildPack(query: BuildPackQuery, deps: BuildPackDeps): Promise<PackBuildResult> {
  const { owner, repo, number, headSha: expectedHead } = query;
  const { client } = deps;
  const builder = deps.builder ?? buildReviewPack;

  const pr = await client.getPR(owner, repo, number);
  const summary = extractPrSummary(pr);
  const headSha = summary.headSha;

  if (expectedHead && expectedHead !== headSha) {
    throw new ValidationError(
      `head_sha mismatch: requested ${expectedHead}, actual head is ${headSha}`,
    );
  }

  let ci;
  try {
    ci = buildCiSnapshot(await client.getCommitStatus(owner, repo, headSha));
  } catch (error) {
    ci = ciUnavailable(error);
  }

  const clientBaseUrl =
    typeof client.getBaseUrl === 'function' ? client.getBaseUrl() : undefined;
  const baseUrl = clientBaseUrl ?? query.baseUrl ?? '';
  if (!query.source && baseUrl.trim() === '') {
    throw new ValidationError('baseUrl: the review port does not expose getBaseUrl() and no baseUrl was injected');
  }
  const source = query.source ?? buildRepoSource(baseUrl, owner, repo);

  return builder({
    source,
    repo: `${owner}/${repo}`,
    prNumber: number,
    baseSha: summary.baseSha,
    headSha,
    ci,
    token: query.token,
    runChecks: query.runChecks ?? false,
    packVersion: query.packVersion,
    env: query.env,
  });
}
