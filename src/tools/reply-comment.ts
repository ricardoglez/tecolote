import { Client } from '../client.js';
import type { ReplyCommentArgs, ReplyCommentResult } from '../types/tools/review-threads.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Responde dentro de un hilo de review existente.
 *
 * La respuesta queda anclada a la misma línea que el comentario padre, así que
 * el revisor la ve en el diff y no en la línea de tiempo. Para empezar un hilo
 * nuevo se usa `submit_review`; para un comentario suelto del PR, `comment_pr`.
 */
export async function replyComment(
  client: Client,
  args: ReplyCommentArgs,
): Promise<ReplyCommentResult> {
  try {
    const comment = await client.replyReviewComment(
      args.owner,
      args.repo,
      args.number,
      args.comment_id,
      args.body,
    );

    return ok(
      JSON.stringify(
        {
          id: comment.id,
          path: comment.path,
          line: comment.position,
          created_at: comment.created_at,
          url: comment.html_url,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Review comment ${args.comment_id} not found in ${args.owner}/${args.repo} (pull request #${args.number}).`,
    });
  }
}
