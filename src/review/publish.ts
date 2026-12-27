import { ValidationError } from '../errors.js';
import { renderReview } from './render.js';
import { validateReview } from './validate.js';
import { ReviewEvent, type ReviewComment, type SubmitReviewResult } from '../types/client.types.js';
import {
  VerdictEvent,
  type AnyValidatedReview,
  type InlineComment,
  type PreparedPublication,
  type PublishReviewDeps,
  type PublishReviewOptions,
  type PublishReviewResult,
  type ReviewPublisherClient,
} from '../types/review.types.js';

/** Eventos de publicación permitidos. Nunca existe `approve`. */
const ALLOWED_EVENTS = new Set<string>([VerdictEvent.Comment, VerdictEvent.RequestChanges]);

/**
 * Traduce un inline renderizado al comentario de Gitea: un comentario
 * `side: 'old'` (sólo v2) ancla por `old_line` (`old_position` de Gitea) y el
 * resto por `line` (`new_position`). En v1 `side` no existe ⇒ `line`, igual que
 * antes. Reaplica en la frontera de publicación la separación old/new de D6.
 */
export function toReviewComment(comment: InlineComment): ReviewComment {
  return {
    path: comment.path,
    body: comment.body,
    ...(comment.side === 'old' ? { old_line: comment.line } : { line: comment.line }),
  };
}

/** Mapea el evento de la gate al `ReviewEvent` de Gitea. Nunca `approve`. */
function mapEvent(event: VerdictEvent): ReviewEvent {
  if (event === VerdictEvent.RequestChanges) {
    return ReviewEvent.RequestChanges;
  }
  if (event === VerdictEvent.Comment) {
    return ReviewEvent.Comment;
  }
  throw new ValidationError(
    `event: ${String(event)} is not allowed; only comment or request_changes`,
  );
}

/**
 * Paso de preparación de la publicación: rechaza eventos no permitidos
 * (`approve` nunca), valida el Review, verifica `commit_id` y lo renderiza.
 * No toca la red: es lo que el pipeline necesita para derivar la clave de
 * idempotencia antes de cualquier POST.
 */
export async function preparePublication(
  options: PublishReviewOptions,
  deps: PublishReviewDeps = {},
): Promise<{ validation: PublishReviewResult['validation']; prepared?: PreparedPublication }> {
  const { review, headDir, author, publisher } = options;
  const validate = deps.validate ?? validateReview;
  const render = deps.render ?? renderReview;

  // Antes de validar/publicar: el evento pedido sólo puede ser comment o
  // request_changes (nunca approve ni valores desconocidos).
  if (options.requestedEvent !== undefined) {
    const requested = options.requestedEvent.toLowerCase();
    if (!ALLOWED_EVENTS.has(requested)) {
      throw new ValidationError(
        `event: ${options.requestedEvent} is not allowed; only comment or request_changes`,
      );
    }
  }

  const validation = await validate(review, {
    headDir,
    author,
    publisher,
    expectedHeadSha: options.expectedHeadSha,
    expectedPackHash: options.expectedPackHash,
    ...(options.v2 !== undefined ? { v2: options.v2 } : {}),
    ...(options.pack !== undefined ? { pack: options.pack } : {}),
  });

  if (!validation.valid || !validation.review || !validation.verdict) {
    // El error de validación queda en `validation.errors` (campo/id); no se publica.
    return { validation };
  }

  const reviewHeadSha = validation.review.head_sha;
  if (options.commit_id !== undefined && options.commit_id !== reviewHeadSha) {
    throw new ValidationError(
      `commit_id: ${options.commit_id} does not match review head_sha ${reviewHeadSha}`,
    );
  }

  const rendered = render(validation.review as AnyValidatedReview, {
    ...(options.sealBaseUrl !== undefined ? { sealBaseUrl: options.sealBaseUrl } : {}),
    ...(options.changedFiles !== undefined ? { changedFiles: options.changedFiles } : {}),
    evidenceValidations: validation.evidence,
  });

  // El evento publicado lo calcula la gate; el declarado en el Review de
  // entrada nunca se usa.
  const event = validation.verdict.event;
  return {
    validation,
    prepared: {
      validation,
      event,
      reviewEvent: mapEvent(event),
      rendered,
      reviewHeadSha,
    },
  };
}

/** POST del review ya preparado, con el `body` exacto que se quiere publicar. */
export async function submitPreparedReview(
  client: ReviewPublisherClient,
  target: { owner: string; repo: string; number: number },
  prepared: PreparedPublication,
  body: string,
): Promise<SubmitReviewResult> {
  return client.submitReview({
    owner: target.owner,
    repo: target.repo,
    number: target.number,
    event: prepared.reviewEvent,
    body,
    comments: prepared.rendered.inline_comments.map(toReviewComment),
    commit_id: prepared.reviewHeadSha,
    // La publicación validada nunca reintenta el POST sola (D5/ARQ-8): un
    // fallo ambiguo sale como `unknown` y se reconcilia por marcador.
    retry: false,
  });
}

/**
 * Gate de publicación: rechaza `approve` (o cualquier evento no permitido),
 * valida y renderiza el Review antes de llamar a `submitReview`, y publica
 * siempre el evento calculado por la gate —nunca el declarado en el Review de
 * entrada. Un Review inválido no se publica.
 *
 * Con `options.v2` valida un `Review` v2 con el contexto del pack y pasa
 * `changedFiles`/`evidenceValidations` al render; sin él la validación v2 sigue
 * fail-closed. `bodySuffix` se añade al body publicado (marcador de idempotencia).
 */
export async function publishReview(
  client: ReviewPublisherClient,
  options: PublishReviewOptions,
  deps: PublishReviewDeps = {},
): Promise<PublishReviewResult> {
  const { owner, repo, number } = options;
  const { validation, prepared } = await preparePublication(options, deps);

  if (!prepared) {
    return { submitted: false, validation };
  }

  const body = `${prepared.rendered.body}${options.bodySuffix ?? ''}`;
  const result = await submitPreparedReview(
    client,
    { owner, repo, number },
    prepared,
    body,
  );

  return {
    submitted: true,
    validation,
    event: prepared.event,
    body,
    inline_comments: prepared.rendered.inline_comments,
    result,
  };
}
