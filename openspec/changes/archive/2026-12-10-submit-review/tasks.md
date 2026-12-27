## 1. Client Layer

- [x] 1.1 Add `submitReview()` method to `Client` class that POSTs to `/pulls/{number}/reviews` with event, body, comments array, and commit_id — `client.ts`, con `eventMap` APPROVED/REQUEST_CHANGES/COMMENT y `comments[]` → `new_line_num` / `old_line_num`
- [x] 1.2 Add types for submitReview input/output in `client.types.ts` — `SubmitReviewOptions` / `SubmitReviewResult` en `types/client.types.ts`; el schema Zod quedó en `types/tools/submit-review.types.ts` (ver «Diferencias con el plan»)
- [x] 1.3 Refactor `approvePR()` to call `this.submitReview()` internally — hecho, y marcado `@deprecated`
- [x] 1.4 Refactor `rejectPR()` to call `this.submitReview()` internally — hecho, y marcado `@deprecated`
- [x] 1.5 Mark `inlineComment()` as `@deprecated` with docs pointing to submitReview — hecho en `client.ts`

## 2. Submit Review Tool

- [x] 2.1 Create `src/types/tools/submit-review.types.ts` with Zod schema: event enum, optional body, optional comments array with path/body/line/old_line/commit_id — 10 campos Zod
- [x] 2.2 Create `src/tools/submit-review.ts` implementing the MCP tool — valida → `client.submitReview()` → `ok()`
- [x] 2.3 Register `submit_review` in `src/index.ts` tool list — registrada (hoy el servidor expone 13 tools)

## 3. Approve & Reject Refactor

- [x] 3.1 Update `approve-pr.ts` to call `submitReview()` instead of direct API call — satisfecho en el cliente: `approve-pr.ts` llama `client.approvePR()`, que por dentro usa `submitReview()`. La tool no tenía llamada directa a la API que quitar.
- [x] 3.2 Update `reject-pr.ts` to call `submitReview()` instead of direct API call — igual que 3.1

## 4. Deprecate Inline Tools

- [x] 4.1 Mark `inline-comment.ts` description with "[DEPRECATED] Use submit_review with comments[] instead" — en `types/tools/inline-comment.types.ts`
- [x] 4.2 Mark `inline-suggestion.ts` description with "[DEPRECATED] Use submit_review with comments[] instead" — en `types/tools/inline-suggestion.types.ts`

## 5. Tests

- [x] 5.1 Write unit tests for `client.submitReview()` — success, validation, error cases — 6 casos nuevos en `client.test.ts` (11-dic-2026): evento APPROVED solo, REQUEST_CHANGES con body + commit_id, `new_line_num`, `old_line_num` sin `new_line_num`, sin `comments` cuando el arreglo va vacío, y 404 → `NotFoundError`. **Este hueco era real**: con el mock de la tool no se probaba nada del mapeo HTTP.
- [x] 5.2 Write unit tests for `submit_review` tool — all event types, with/without comments, validation errors — `tools/submit-review.test.ts`: 6 casos
- [x] 5.3 Write unit tests for `submit_review` with old_line — incluido en 5.2
- [x] 5.4 Update `approve-pr.test.ts` mocks to verify it calls submitReview — resuelto en 5.1: la indirección vive en `client.approvePR()`, así que el test de la tool sigue verificando su propio contrato (`client.approvePR` llamado) y el mapeo se prueba donde ocurre
- [x] 5.5 Update `reject-pr.test.ts` mocks to verify it calls submitReview — igual que 5.4

## 6. Documentation

- [x] 6.1 Update README.md: add submit_review to tools table, mark inline_comment/inline_suggestion as deprecated — hecho
- [x] 6.2 Update `scripts/test-tool.sh` with submit_review case — hecho

## Diferencias con el plan

El plan se escribió antes de implementar; lo que salió distinto, y por qué:

1. **Tipos**: el plan pedía `src/tools/submit-review.types.ts`. La convención del repo es `src/types/tools/`, así que ahí viven el schema y los tipos de las tools; los de `client.ts` en `types/client.types.ts`.
2. **`approve-pr.ts` / `reject-pr.ts`** no se tocaron: la refactorización se hizo una capa abajo, en `client.approvePR()` / `client.rejectPR()`, que ahora delegan en `submitReview()`. La tool no hablaba con la API directamente, así que no había nada que cambiar ahí.
3. **`resolve_comment` / `unresolve_comment`** entraron a este change (grupo 7), que no estaba en el plan original: son parte del mismo tema —hilos de review— y quedaron con su e2e contra Gitea real.

## 7. Resolve / unresolve review threads

- [x] 7.1 RED: tests de `client.ts` — `resolveReviewComment` / `unresolveReviewComment` pegan al endpoint correcto, aceptan 204 sin cuerpo, y mapean 403 → `PermissionError` y 404 → `NotFoundError`
- [x] 7.2 GREEN: métodos en `client.ts` + helper `postNoContent` (204 no se parsea como JSON)
- [x] 7.3 RED: tests de las tools `resolve_comment` / `unresolve_comment` (cierre, reapertura y comentario inexistente)
- [x] 7.4 GREEN: `src/tools/resolve-comment.ts`, `src/tools/unresolve-comment.ts` y `src/types/tools/comment-thread.types.ts`
- [x] 7.5 Registrar las dos tools en `index.ts` (registro + `inputSchemasByName`) y actualizar el test de registro (11 → 13 tools)
  - Evidencia (10-dic-2026, corrida del padre): RED con `client.resolveReviewComment is not a function` (3 fallos + 2 suites sin importar) → GREEN 24/24 en los tres archivos; suite completa **82 tests**; `tsc` exit 0. `integration.test.ts` sigue sin recolectar por el SDK ausente (preexistente).
  - **E2E contra Gitea real (10-dic-2026, con el gateway ya reiniciado y el token nuevo):** `tools/list` del servidor vivo expone 13 tools. `resolve_comment` cerró los 5 hilos del PR `portfolio#16` (ids 1220, 1222, 1224, 1226, 1230) y **se verificó releyendo la API**, no con el `resolved: true` de la tool: los cinco quedaron con `resolver.login = octo`. Viaje redondo en el 1230: `unresolve_comment` → `resolver` vuelve a `None` → `resolve_comment` → resuelto otra vez.
  - El e2e dejó un dato más: en Gitea 1.27 **no existe** `GET /pulls/{index}/comments` (contesta `not found`). Los comentarios de review se listan por `/pulls/{index}/reviews` y `/pulls/{index}/reviews/{id}/comments`.
  - Lo que la tool NO puede hacer, y por eso queda escrito en su descripción: resolver un comentario de `comment_pr`, porque ese objeto (issue comment) no tiene campo `resolver` ni hilo.

## 8. Final Verification

- [x] 8.1 Run full test suite (`pnpm test`) — 82 tests, 18 suites; `integration.test.ts` sin recolectar por el SDK ausente (preexistente)
- [x] 8.2 Run build (`pnpm build`) — `tsc` exit 0
- [x] 8.3 Push branch and create MR — PR #19, mergeado el 10-dic-2026
