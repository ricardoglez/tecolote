import { Client } from '../client.js';
import { ValidationError } from '../errors.js';
import type { CreatePrArgs, CreatePrResult } from '../types/tools/create-pr.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Create a new pull request in a Gitea repository.
 *
 * Use this tool when the agent needs to open a PR with a title, head branch,
 * base branch, and an optional body.
 */
export async function createPr(client: Client, args: CreatePrArgs): Promise<CreatePrResult> {
  if (!args.title || !args.head || !args.base) {
    const missing = [
      !args.title ? 'title' : undefined,
      !args.head ? 'head' : undefined,
      !args.base ? 'base' : undefined,
    ].filter(Boolean) as string[];
    throw new ValidationError(`Missing required fields: ${missing.join(', ')}`);
  }

  try {
    const pr = await client.createPR(
      args.owner,
      args.repo,
      args.title,
      args.head,
      args.base,
      args.body,
    );

    return ok(JSON.stringify({ number: pr.number, url: pr.url }, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Repository ${args.owner}/${args.repo} not found.`,
    });
  }
}
