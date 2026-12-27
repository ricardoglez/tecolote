import { Client } from '../client.js';
import type { PullReviewCommentResponse } from '../types/client.types.js';
import type {
  ListReviewCommentsArgs,
  ListReviewCommentsResult,
  ReviewThreadEntry,
} from '../types/tools/review-threads.types.js';
import { ok, asToolError } from './tool-error.js';

/**
 * Mapea el comentario crudo de Gitea al shape que consume el agente.
 *
 * `resolved` se calcula: Gitea guarda quién cerró el hilo en `resolver` y lo
 * deja en `null` mientras siga abierto. `position` es la línea del lado nuevo
 * del diff; viene `null` en comentarios sobre la línea vieja o *outdated*, y
 * **`0`** cuando Gitea no pudo anclar el comentario a una línea (medido: los
 * comentarios creados por API con `new_line_num` en 1.27 quedan en 0). Un `0`
 * se reporta como `null`: es «no sé la línea», no «la línea 0».
 */
function toThreadEntry(comment: PullReviewCommentResponse): ReviewThreadEntry {
  return {
    id: comment.id,
    review_id: comment.pull_request_review_id,
    path: comment.path,
    line: comment.position !== null && comment.position > 0 ? comment.position : null,
    author: comment.user?.login ?? null,
    resolved: comment.resolver !== null && comment.resolver !== undefined,
    created_at: comment.created_at,
    body: comment.body,
    url: comment.html_url,
  };
}

/**
 * Lista los hilos de review de un PR (los anclados a una línea del diff).
 *
 * No incluye los comentarios de la línea de tiempo, que no tienen hilo ni
 * estado de resolución: esos no se pueden responder ni resolver.
 */
export async function listReviewComments(
  client: Client,
  args: ListReviewCommentsArgs,
): Promise<ListReviewCommentsResult> {
  try {
    const comments = await client.listReviewComments(
      args.owner,
      args.repo,
      args.number,
      args.review_id,
    );

    return ok(JSON.stringify({ comments: comments.map(toThreadEntry) }, null, 2));
  } catch (error) {
    return asToolError(error, {
      notFoundMessage: `Pull request #${args.number} not found in ${args.owner}/${args.repo}.`,
    });
  }
}
