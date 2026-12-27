import { Client } from '../client.js';
import { ok, asToolError } from './tool-error.js';
import type { CommentThreadArgs, CommentThreadResult } from '../types/tools/comment-thread.types.js';

/**
 * Cierra el hilo de un comentario de review.
 *
 * Sólo aplica a comentarios anclados a una línea del diff (los que nacen de
 * `submit_review` con `comments[]`, o de `inline_comment`). Un comentario hecho
 * con `comment_pr` vive en la línea de tiempo del PR y no tiene estado que
 * resolver: Gitea ni siquiera expone el campo `resolver` en ese objeto.
 */
export async function resolveComment(
  client: Client,
  args: CommentThreadArgs,
): Promise<CommentThreadResult> {
  try {
    await client.resolveReviewComment(args.owner, args.repo, args.comment_id);

    return ok(
      JSON.stringify({ comment_id: args.comment_id, resolved: true }, null, 2),
    );
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Review comment ${args.comment_id} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
