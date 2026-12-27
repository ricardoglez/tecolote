## Why

El servidor puede crear hilos de review (`submit_review` con `comments[]`) y cerrarlos (`resolve_comment`), pero **no puede contestarlos**. Cuando el revisor automático deja un hallazgo y el autor del PR le responde, la única salida hoy es `comment_pr` —que cae en la línea de tiempo del PR, pierde el ancla a la línea del diff y deja el hilo abierto— o un `submit_review` nuevo, que crea comentarios nuevos y duplica el hallazgo en vez de responderlo.

Lo que se creía hasta ahora («la API no acepta respuestas inline: 405») es un diagnóstico equivocado sobre el endpoint, no una limitación de Gitea. Medido contra la instancia (Gitea 1.27.0): `POST /repos/{owner}/{repo}/pulls/{index}/comments/{id}/replies` existe (`repoCreatePullReviewCommentReply`), contesta 201 con el `PullReviewComment` creado. El 405 viene de `POST /pulls/{index}/reviews/{id}/comments`, que sólo acepta `GET`.

Falta además poder **leer** los hilos con su `id`: `get_pr` no los trae y `GET /pulls/{index}/comments` no existe en esta versión (404). Sin eso, `reply_comment` sería inutilizable por un agente.

## What Changes

- **NEW** tool `list_review_comments` — lista los comentarios de review de un PR con su `id`, autor, línea, estado de resolución y cuerpo, para poder responderlos o resolverlos
- **NEW** tool `reply_comment` — responde dentro de un hilo de review existente vía `POST /pulls/{index}/comments/{id}/replies`; la respuesta queda anclada a la misma línea y en el mismo hilo
- Sin cambios en las tools existentes; nada se depreca (`comment_pr` sigue siendo la tool de la línea de tiempo)

## Capabilities

### New Capabilities

- `review-threads`: lectura y respuesta de hilos de comentarios anclados al diff de un PR. Mapea 1:1 a `GET /pulls/{index}/reviews` + `GET /pulls/{index}/reviews/{id}/comments` (lectura) y `POST /pulls/{index}/comments/{id}/replies` (respuesta).

### Modified Capabilities

- Ninguna. `submit_review`, `resolve_comment` y `unresolve_comment` quedan intactos.

## Impact

- `src/client.ts` — métodos `listReviewComments()` y `replyReviewComment()`
- `src/types/client.types.ts` — tipos de la respuesta de Gitea (`PullReviewCommentResponse`, `PullReviewSummary`)
- `src/types/tools/review-threads.types.ts` — **NEW** (nombres, descripciones, schemas Zod, tipos)
- `src/tools/list-review-comments.ts` — **NEW**
- `src/tools/reply-comment.ts` — **NEW**
- `src/index.ts` — registrar ambas tools en `toolRegistrations` e `inputSchemasByName`
- `src/__tests__/tools/list-review-comments.test.ts`, `src/__tests__/tools/reply-comment.test.ts` — **NEW**
- `src/__tests__/client.test.ts` — tests de las dos llamadas HTTP
- `src/__tests__/index.test.ts` — `EXPECTED_TOOL_NAMES` a 15 tools
- `README.md` — filas en la tabla de tools + la sección de los dos tipos de comentario
- `scripts/test-tool.sh` — casos `list-review-comments` y `reply-comment`
