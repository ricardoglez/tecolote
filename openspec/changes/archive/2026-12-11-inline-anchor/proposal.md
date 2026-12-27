## Why

`submit_review` arma cada comentario inline con `new_line_num` / `old_line_num`, pero el schema de Gitea se llama **`new_position` / `old_position`** desde hace varias versiones. El campo desconocido se ignoraba en silencio: el comentario se creaba, pero **anclado a `position: 0`** — se dibujaba al inicio del diff en vez de en la línea pedida (medido en el PR #26 con Gitea 1.27: un comentario pedido en la línea 215 quedó en 0).

Con **Gitea 28.4.0** eso dejó de ser silencioso y se volvió un **fallo duro**:

```
POST /pulls/26/reviews  {"comments":[{"path":"src/client.ts","body":"x","new_line_num":215}]}
→ 422 {"message":"review comments require a path and a positive new_position or old_position"}

POST /pulls/26/reviews  {"comments":[{"path":"src/client.ts","body":"x","new_position":215}]}
→ 200, comentario con position: 215
```

O sea: desde el upgrade, `submit_review` con `comments[]` y los wrappers `inline_comment` / `inline_suggestion` están **rotos**, y con ellos la capacidad central del revisor (dejar hallazgos anclados a la línea).

## What Changes

- `submitReview()` manda `new_position` / `old_position` (los nombres reales del contrato de Gitea)
- El schema de `submit_review` exige que **cada** comentario declare `line` u `old_line` (Gitea rechaza un comentario sin ancla positiva): falla antes del round trip, con mensaje propio
- Se corrigen los dos tests de caracterización del cliente, que afirmaban el payload equivocado y por eso blindaban el bug
- Se corrige el spec canónico `submit-review` (decía `new_line_num`) vía el delta de este change
- Sin cambios en la interfaz pública de las tools: los argumentos siguen siendo `line` / `old_line`

## Capabilities

### New Capabilities

- Ninguna.

### Modified Capabilities

- `submit-review`: los comentarios inline se anclan con `new_position` / `old_position` y cada comentario sin `line` ni `old_line` se rechaza en la validación del schema.

## Impact

- `src/client.ts` — el mapeo de `comments[]` en `submitReview()`
- `src/types/client.types.ts` — `GiteaReviewComment` y los comentarios de `ReviewComment` con los nombres reales
- `src/types/tools/submit-review.types.ts` — refinamiento del `comments` en el schema Zod
- `src/__tests__/client.test.ts` — los tests de payload inline
- `src/__tests__/tools/submit-review.test.ts` — rechazo de comentario sin ancla
- `openspec/specs/submit-review/spec.md` — se corrige al archivar (el delta vive en este change)
- `README.md` — la nota del hallazgo pasa a "corregido"
