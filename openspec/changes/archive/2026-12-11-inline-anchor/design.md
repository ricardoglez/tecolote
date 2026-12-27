## Context

`submit_review` acepta `comments[]` con `path`, `body`, `line`, `old_line` y `commit_id`. El cliente mapea `line` → `new_line_num` y `old_line` → `old_line_num`, y desde ahí arma el POST a `/pulls/{index}/reviews`.

Ese nombre no existe en el contrato de Gitea. Medido contra la instancia real:

| Versión | Payload con `new_line_num` | Resultado |
|---|---|---|
| 1.27.0 | aceptado, campo ignorado | `201`, comentario con **`position: 0`** (arriba del diff) |
| 28.4.0 | — | **`422`**: *review comments require a path and a positive new_position or old_position* |
| 28.4.0 | `new_position: 215` | `200`, comentario con **`position: 215`** |

`CreatePullReviewComment` en el swagger de 1.27 **y** de 28.4 declara exactamente `body`, `new_position`, `old_position`, `path`. Nunca hubo `new_line_num`.

## Goals / Non-Goals

**Goals:**
- Que un comentario inline quede en la línea pedida, verificado por el `position` que devuelve Gitea
- Que un comentario sin ancla (`line` ni `old_line`) falle en la validación del schema, no en un 422 del servidor
- Dejar el contrato escrito en el spec y en un test que no se pueda volver a equivocar

**Non-Goals:**
- Cambiar los argumentos públicos (`line` / `old_line` se quedan como están: son la línea del diff, no la del payload)
- Tocar `list_review_comments`, `reply_comment` ni `resolve_comment` (ya usan el contrato correcto)
- Soportar `commit_id` por comentario más allá de lo que ya hace el cliente

## Decisions

### Decisión 1: mandar `new_position` / `old_position`

**Opción elegida:** renombrar el mapeo en `submitReview()` y en el tipo interno `GiteaReviewComment`.

**Alternativas consideradas y descartadas:**
- Mandar las dos parejas (`new_line_num` + `new_position`) — Gitea 28.4 acepta campos desconocidos, pero mandar un campo que no existe es deuda que el próximo upgrade vuelve a romper, y el spec quedaría ambiguo.
- Actualizar Gitea en vez de arreglar el payload — al revés: la versión nueva es la que exige el contrato correcto.
- Dejar que el usuario ponga el número de posición a mano — filtra detalles del diff a la interfaz pública, y `line` ya es lo que `submit_review` documenta.

**Razón:** es el contrato que el servidor declara en su swagger y el que produce el anclaje correcto.

### Decisión 2: validar el ancla en el schema, no esperar el 422

**Opción elegida:** refinamiento Zod sobre `comments[]`: cada comentario debe traer `line` u `old_line`, y ambos son enteros positivos.

**Alternativa considerada:** dejar que Gitea conteste 422 con su mensaje.

**Razón:** el 422 llega después de un round trip, en inglés y a mitad de un review con varios comentarios: el agente no sabe **cuál** de los comentarios está mal. La validación local dice qué campo falta y no gasta una petición. Además `position` tiene que ser **positiva** (Gitea rechaza 0): el `positive()` del schema ya lo cubre.

### Decisión 3: los tests de payload son del cliente, y ahora afirman el contrato real

**Opción elegida:** el test de caracterización en `client.test.ts` afirma `new_position` / `old_position`, y se agrega el caso de un comentario con las dos líneas (`line` + `old_line`).

**Razón:** los dos tests que existían **afirmaban `new_line_num`**: probaban que el código hiciera lo que el código hace, así que el bug era invisible para la suite aunque la respuesta de Gitea ya lo delataba (`position: 0`). Un test de payload tiene que citar el contrato del servidor, no la implementación.

### Decisión 4: la verificación de verdad es el `position` que devuelve Gitea

**Opción elegida:** el e2e crea un review con un comentario en una línea conocida, relee `GET /pulls/{index}/reviews/{id}/comments` y exige `position == línea pedida`; después borra el review.

**Razón:** un `200` sólo dice que el payload fue aceptado. El `position` es el único campo que prueba el anclaje, y es justo el que estaba en 0.

## API

Sin cambios visibles: `submit_review({owner, repo, number, event, body?, comments: [{path, body, line?, old_line?, commit_id?}]})`.

## Risks / Trade-offs

- **[Riesgo] Instancias con Gitea viejo (< 1.20) que sí esperaban `new_line_num`.** No aplica al objetivo del producto (Gitea/Forgejo modernos) y el contrato actual es el del swagger 1.27/28.4. Si aparece una instancia vieja, el síntoma será un 422 explícito, no un anclaje silencioso.
- **[Trade-off] Validar en el schema endurece la tool:** un comentario con sólo `commit_id` y sin línea ya no pasa. Es correcto: Gitea tampoco lo acepta, y hasta ahora fallaba más tarde y peor.
- **[Riesgo] El spec canónico `submit-review` sigue diciendo `new_line_num` hasta que se archive el change.** Se archiva junto con `review-threads`; mientras tanto el delta es la fuente de verdad y lo dice explícitamente.

## Archivos afectados

| Archivo | Cambio |
|---------|--------|
| `src/client.ts` | **~** mapeo `line → new_position`, `old_line → old_position` |
| `src/types/client.types.ts` | **~** `GiteaReviewComment` + comentarios de `ReviewComment` |
| `src/types/tools/submit-review.types.ts` | **+** `.refine()` en `comments[]` (ancla obligatoria) |
| `src/__tests__/client.test.ts` | **~** dos tests de payload + caso `line` + `old_line` |
| `src/__tests__/tools/submit-review.test.ts` | **+** rechazo de comentario sin ancla |
| `openspec/changes/inline-anchor/specs/submit-review/spec.md` | **NEW** delta MODIFIED |
| `README.md` | **~** la nota del hallazgo pasa a corregido |
