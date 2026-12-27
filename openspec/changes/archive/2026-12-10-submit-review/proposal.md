## Why

`inline_comment` e `inline_suggestion` están rotos porque usan un endpoint de PR comments (`/pulls/{id}/comments`) que no existe en Gitea. En Gitea, todos los inline comments se crean como parte de un Pull Request Review. En lugar de parchear tools individuales, rediseñamos el flujo para mapear 1:1 con la API real de Gitea.

## What Changes

- **NEW** `submit_review` tool — crea un review con event + body + inline comments opcionales
- **DEPRECATE** `inline_comment` — se reemplaza por `comments[]` dentro de `submit_review`
- **DEPRECATE** `inline_suggestion` — se reemplaza por `comments[]` con formato ```suggestion
- **KEEP** `approve_pr` / `reject_pr` — quedan como wrappers de `submit_review({event})`
- **KEEP** `comment_pr` — timeline comment, no relacionado con reviews
- **NEW** `resolve_comment` / `unresolve_comment` — cierran y reabren hilos de review
  (`POST /pulls/comments/{id}/resolve` y `/unresolve`). Sólo aplica a comentarios anclados a una
  línea del diff: un `comment_pr` vive en la línea de tiempo, no tiene campo `resolver` y Gitea
  contesta 404.
- Update docs y README

## Capabilities

### New Capabilities

- `submit-review`: Tool que crea un Pull Request Review con event (approve/request_changes/comment), summary body, y array de inline comments. Mapea 1:1 a `POST /repos/{owner}/{repo}/pulls/{index}/reviews`.

### Modified Capabilities

- `approve-pr`: Cambiar implementación interna para usar `submit_review` como backend. La tool pública no cambia.
- `reject-pr`: Cambiar implementación interna para usar `submit_review` como backend. La tool pública no cambia.

## Impact

- `src/client.ts` — agregar método `submitReview()`, deprecar `inlineComment()`, modificar `approvePR()`/`rejectPR()` para usar submitReview internamente
- `src/client.ts` — agregar `resolveReviewComment()` / `unresolveReviewComment()` (respuesta 204 sin cuerpo, vía un helper `postNoContent`)
- `src/tools/resolve-comment.ts` — **NEW**
- `src/tools/unresolve-comment.ts` — **NEW**
- `src/types/tools/comment-thread.types.ts` — **NEW**, schema compartido por las dos tools
- `src/tools/inline-comment.ts` — deprecar
- `src/tools/inline-suggestion.ts` — deprecar
- `src/tools/submit-review.ts` — **NEW**
- `src/tools/approve-pr.ts` — refactor para llamar submit_review
- `src/tools/reject-pr.ts` — refactor para llamar submit_review
- Tests: actualizar tests de approve/reject, agregar tests de submit_review, tests de inline_comment marcar como deprecated
- README: actualizar tabla de tools
- **BREAKING**: `inline_comment` ya no es la forma de comentar inline. Los clientes que usaban esta tool deben migrar a `submit_review` con `comments[]`.
