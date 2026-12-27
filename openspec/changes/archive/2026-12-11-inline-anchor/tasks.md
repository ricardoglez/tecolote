## 1. Contrato del cliente

- [x] 1.1 RED: test de caracterización — un comentario con `line: 7` arma el payload con `new_position: 7` y **sin** `new_line_num` (`client.test.ts` → «comentario sobre línea nueva: manda new_position»)
- [x] 1.2 GREEN: mapeo en `submitReview()` y `GiteaReviewComment` con los nombres reales
- [x] 1.3 RED: `old_line: 3` → `old_position: 3` y sin `new_position` («comentario sobre línea borrada»)
- [x] 1.4 RED: `line: 12` + `old_line: 9` → las dos claves en el mismo comentario («comentario con las dos líneas»)

## 2. Validación del schema

- [x] 2.1 RED: `submit_review` con un comentario sin `line` ni `old_line` falla en el schema y no llama al cliente
- [x] 2.2 GREEN: `.superRefine()` en `comments[]` con mensaje que nombra el comentario incompleto (incluye `path` y el índice)
- [x] 2.3 RED: `line: 0` se rechaza (Gitea exige posición positiva)

## 3. Gates del repo

- [x] 3.1 `pnpm test` — **evidencia (sesión principal, 11-dic-2026):** `Test Files 21 passed (21)` / `Tests 123 passed (123)` (eran 117; +5 del schema y +1 de payload con las dos líneas).
- [x] 3.2 `pnpm build` y `pnpm typecheck` en 0 (`tsc` y `tsc --noEmit -p tsconfig.json`).
- [x] 3.3 `openspec validate inline-anchor --strict` → `Change 'inline-anchor' is valid`.

## 4. E2E contra Gitea real (28.4.0)

- [x] 4.1 `submit_review` con `comments: [{path: "src/client.ts", line: 214}]` → review **48**, `state: COMMENT`, 1 comentario.
- [x] 4.2 Releer `GET /pulls/26/reviews/48/comments` → **`position: 214`** (antes del fix era `0`).
- [x] 4.3 `submit_review` con un comentario sin ancla → `isError: true` con `Comment 1 on "src/client.ts" needs "line" or "old_line": Gitea requires a positive new_position or old_position to anchor it.`, **sin petición HTTP**.
- [x] 4.4 Review de prueba borrado (`DELETE /pulls/26/reviews/48` → 204); el PR #26 queda con sus dos hilos previos (43 con 1 comentario, 44 con 3).

## 5. Documentación

- [x] 5.1 README: la nota del hallazgo pasa a «Fixed», con el dato de que 28.4.0 rechaza el payload viejo con 422 y que la validación del schema cubre el comentario sin ancla.

> Nota de honestidad: los ciclos RED/GREEN se corrieron en un solo pase (tests y código juntos). El primer
> `pnpm test` de este change salió en rojo por el import faltante de `submitReviewInputSchema`, no por una
> aserción. El valor de estos tests es el contrato que afirman —los dos que existían afirmaban
> `new_line_num`, o sea blindaban el bug— y la prueba de fondo es el E2E con el `position` que devuelve Gitea.
