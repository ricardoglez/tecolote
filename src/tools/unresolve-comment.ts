import { Client } from '../client.js';
import { ok, asToolError } from './tool-error.js';
import type { CommentThreadArgs, CommentThreadResult } from '../types/tools/comment-thread.types.js';

/**
 * Reabre un hilo de review que se había marcado como resuelto.
 *
 * Igual que `resolve_comment`, sólo funciona con comentarios anclados a una
 * línea del diff.
 */
export async function unresolveComment(
  client: Client,
  args: CommentThreadArgs,
): Promise<CommentThreadResult> {
  try {
    await client.unresolveReviewComment(args.owner, args.repo, args.comment_id);

    return ok(
      JSON.stringify({ comment_id: args.comment_id, resolved: false }, null, 2),
    );
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Review comment ${args.comment_id} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
