## 1. Types

- [x] 1.1 `PullReviewCommentResponse` y `PullReviewSummary` en `src/types/client.types.ts` (`id`, `path`, `position: number | null`, `original_position`, `resolver: { login } | null`, `pull_request_review_id`, `created_at`, `html_url`, `body`; el summary con `id` + `comments_count`)
- [x] 1.2 `src/types/tools/review-threads.types.ts` con `LIST_REVIEW_COMMENTS_NAME`, `REPLY_COMMENT_NAME`, sus descripciones, los dos schemas Zod (`.extend()` sobre `prIdentifierSchema`, `comment_id` reusado de `comment-thread.types.ts`), `zodToJsonSchema` y los tipos de args/resultado

## 2. Client Layer

- [x] 2.1 RED: test de `client.replyReviewComment` — `POST`, URL `/repos/octo/test-repo/pulls/42/comments/101/replies`, payload `{ body }`
- [x] 2.2 GREEN: `replyReviewComment()` que parsea el 201 como `PullReviewCommentResponse`
- [x] 2.3 RED: 403 → `PermissionError`, 404 → `NotFoundError` en el endpoint de replies
- [x] 2.4 RED: test de `client.listReviewComments` sin `review_id` — `GET /pulls/42/reviews`, y por cada review con `comments_count > 0` un `GET /pulls/42/reviews/{id}/comments`, aplanado
- [x] 2.5 GREEN: `listReviewComments()` con el recorrido reviews → comments
- [x] 2.6 RED: con `review_id` hace **una sola** petición a `/reviews/7/comments`
- [x] 2.7 RED: ningún review con comentarios → `[]` y cero peticiones a `reviews/{id}/comments`

## 3. Tools

- [x] 3.1 RED: `replyComment` delega en `client.replyReviewComment` con los argumentos y devuelve `{ id, path, line, created_at, url }`
- [x] 3.2 GREEN: `src/tools/reply-comment.ts` (`ok(...)` / `asToolError` con mensaje que nombra el `comment_id`)
- [x] 3.3 RED: el schema rechaza `body: ""` y la ausencia de `comment_id`
- [x] 3.4 RED: `NotFoundError` → `isError: true` con el id y "not found"
- [x] 3.5 RED: `listReviewComments` delega y devuelve `resolved: true/false` calculado desde `resolver`
- [x] 3.6 GREEN: `src/tools/list-review-comments.ts`
- [x] 3.7 RED: `line: null` se conserva como `null` (no se inventa el número)
- [x] 3.7b RED: `position: 0` (Gitea no pudo anclar) también sale como `line: null`
- [x] 3.8 RED: lista vacía → resultado exitoso con `[]`
- [x] 3.9 RED: `NotFoundError` → `isError: true` con el número del PR
- [x] 3.10 `review_id` sale en cada entrada (Gitea no expone el id del padre; el consumidor agrupa por `(review_id, path, line)`)

## 4. Registration

- [x] 4.1 `list_review_comments` y `reply_comment` registrados en `toolRegistrations` **y** en `inputSchemasByName` de `src/index.ts`
- [x] 4.2 `EXPECTED_TOOL_NAMES` actualizado a 15 tools en `src/__tests__/index.test.ts` **y** en el listado hardcodeado de `src/__tests__/integration.test.ts` (son dos copias, no una)

## 5. Documentation

- [x] 5.1 README.md: filas de las dos tools en la tabla, el diagrama de secuencia y la sección «Replying inside a thread» (trampa del 405 y por qué `line` puede ser `null`)
- [x] 5.2 `scripts/test-tool.sh`: casos `list-review-comments` y `reply-comment` con sus líneas de uso

## 6. Final Verification

- [x] 6.1 `pnpm test` — **evidencia (sesión principal, 11-dic-2026):** `Test Files 21 passed (21)` / `Tests 117 passed (117)`. Sin fallos preexistentes: la suite entera está verde, `integration.test.ts` incluido.
- [x] 6.2 `pnpm build` — **evidencia:** `tsc` con `BUILD_EXIT=0`; `pnpm typecheck` (`tsc --noEmit -p tsconfig.json`) también en 0.
- [x] 6.3 `openspec validate review-threads --strict` — `Change 'review-threads' is valid`.
- [x] 6.4 `tools/list` del binario compilado (JSON-RPC por stdio, sin SDK) — **evidencia:** 15 tools; `reply_comment.required = [owner, repo, number, comment_id, body]`, `list_review_comments.required = [owner, repo, number]`.
- [x] 6.5 E2E contra Gitea real, PR #26 del propio repo: (A) `submit_review` con `comments[]` creó el hilo → `list_review_comments` lo devolvió con `id` y `resolved: false`; (B) hilo anclado a la línea 215 (creado por API con `new_position`) → `reply_comment` respondió y la respuesta quedó en **el mismo hilo** (`/pulls/26/reviews/44/comments` con `position: 215`, mismo `path`), no en la línea de tiempo; (C) `resolve_comment` cerró el hilo y el relistado dio `resolved: true`; (D) `reply_comment` con `comment_id` inexistente → `isError: true`, «Review comment 999999 not found in example/tecolote (pull request #26)»; (E) `list_review_comments` sobre PR inexistente → `isError: true`, «Pull request #999999 not found». (slug `example/tecolote` es anterior a la sanitización; en el árbol actual el slug es `example/tecolote-sandbox`).
- [x] 6.6 Diff revisado: sólo los archivos del design; sin symlinks ni archivos fuera del encargo.

> Nota de honestidad: los ciclos RED/GREEN **no** se corrieron uno por comportamiento. Los tests y la implementación se escribieron en el mismo pase; el primer `pnpm test` salió rojo únicamente por el contrato de tools (`EXPECTED_TOOL_NAMES` y `integration.test.ts`), que es exactamente el test que el cambio debía romper. La evidencia de la sesión principal es la suite completa verde (117), el build, el `tools/list` del binario compilado y el E2E de 6.5.

> Hallazgo fuera del alcance (documentado en `design.md` y README, **no** arreglado aquí): `submit_review` manda `new_line_num`/`old_line_num`, pero Gitea 1.27 espera `new_position`/`old_position`; el campo se ignora y el comentario queda con `position: 0` (comprobado: con `new_position: 215` el comentario sí ancla en 215). Es un change aparte.
