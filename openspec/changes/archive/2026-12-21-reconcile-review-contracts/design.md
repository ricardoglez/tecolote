## Context

Fase F0 del plan de integración (ver `reviews/2026-12-20-arquitectura/PLAN-INTEGRACION.md`, sección
"F0 — reconcile-review-contracts" en la rama `archivo-redactor`). Cierra ARQ-5, ARQ-9, ARQ-10,
ARQ-14, ARQ-16, ARQ-17, ARQ-18 y ARQ-19 sin tocar el flujo determinista. Restricciones del repo
(`openspec/config.yaml`): sin frameworks de DI, una función por tool, tipos en `*.types.ts`, `ok()` /
`asToolError()`, TDD estricto.

## Goals

- Una sola estructura de registro de tools, con un único catch-all que convierte cualquier throw del
  handler en tool error.
- `validate_review` que no rechace la promesa por un PR sin shas y que pase `prNumber` al worktree.
- `list_review_comments` completo (todas las reviews) y acotado (concurrencia ≤ 4).
- Pack sin campos muertos; tipos inline extraídos; salida tipada de `submit_review`; docs al día.
- Ids honestos en las tools inline.

## Non-Goals

- No se implementa nada de F1..F6 (identidad remota, evidencia v2, `publish_validated_review`,
  acknowledgment de salud, unificación de runtime).
- No se cambia el contrato del Review/ReviewPack ni el renderer.
- No se añaden tools (siguen 18).

## Decisions

### D1 — Registry único de tools con catch-all del handler

`src/index.ts` define un arreglo `ToolDefinition<TArgs>` con `name`, `description`, `inputSchema`,
`inputJsonSchema` y `handler`; el adaptador MCP envuelve el handler en `try/catch → asToolError`.
El handler sigue devolviendo `CallToolResult`: las tools conservan su serialización y sus mensajes de
error contextuales (`asToolError(error, { notFoundMessage, … })`), así que F0 no añade `TPayload` ni
`outputSchema` al registry.

- *Alternativa considerada:* `ToolDefinition<TArgs, TPayload>` con `outputSchema` y serialización del
  payload en el adaptador. **Pospuesta a F5:** exige cambiar el contrato de las 18 tools (devolver
  payload y perder los `notFoundMessage` por tool) y hoy no hay consumidor que valide contra
  `outputSchema`; el objetivo de F0 (fuente única + catch-all) no la necesita.
- *Pendiente (no bloquea F0):* tipar cada entrada del registry con su `TArgs` (hoy el arreglo es
  `ToolDefinition[]` y cada handler castea `args as XArgs`) y derivar `inputJsonSchema` de
  `inputSchema` con `zodToJsonSchema` en el adaptador (hoy las 18 entradas llevan el JSON schema a
  mano al lado del zod, así que siguen siendo dos representaciones que pueden derivar). Ambas caben
  en F5, cuando el registry gane `outputSchema` y se toque el contrato de las 18 tools.
- *Alternativa considerada:* mantener las dos estructuras (`toolRegistrations` + `inputSchemasByName`)
  y sólo añadir un test que las compare. **Rechazada:** la duplicación es la fuente del bug (una tool
  nueva registrada a medias produce un error críptico); con un arreglo único la omisión no compila.
- *Alternativa considerada:* poner try/catch dentro de cada handler. **Rechazada:** boilerplate en 18
  tools y se repite para la próxima; el catch-all del adaptador es el único que cubre a todas.
- Los tipos de `ToolDefinition` viven en `src/types/tool-registry.types.ts` (regla del repo: nada
  inline).

### D2 — `validate_review`: summary dentro del try y `prNumber` al worktree

`extractPrSummary(pr)` se mueve dentro del `try`; la rama automática pasa `prNumber: args.number` a
`withWorktree` para habilitar el fallback `refs/pull/<n>/head` (`worktree.ts:119-129`).

- *Alternativa considerada:* validar el shape del PR antes de llamar a `extractPrSummary`.
  **Rechazada:** duplica una validación que ya existe dentro del helper y deja el throw en otro lugar;
  el contrato de error de la tool es "todo error esperado vuelve como tool error".
- *Alternativa considerada:* dejar el fallback sin `prNumber`. **Rechazada:** el parámetro existe
  justamente para ese caso y la rama remota ya conoce el número.

### D3 — Paginación de `/reviews` y fan-out acotado

`Client.listReviewComments` pagina `/reviews` con `page`/`limit` (`MAX_LIMIT=50`) hasta la última
página o `MAX_PAGE`; el fan-out se hace con un helper `mapWithConcurrency(items, 4, fn)`. La tool
devuelve un solo envelope `{ comments }`: una llamada recorre todas las páginas de `/reviews`, así
que no hay cursor de entrada ni `next_cursor` de salida (sólo aparecería al topar `MAX_PAGE`, donde
el cursor ya no puede avanzar; F0 no lo incluye).

- *Alternativa considerada:* pasar `limit=50` a `/reviews` y conformarse con la primera página.
  **Rechazada:** Gitea topa en 50 por página; una PR con muchas reviews se trunca en silencio
  (justo lo que el spec ya promete: "every review").
- *Alternativa considerada:* `Promise.all` sin límite (lo de hoy). **Rechazada:** N+1 sin cota contra
  la API; el test fija el contador de llamadas en paralelo ≤ 4.

### D4 — Campos muertos fuera y tipos inline extraídos

Se eliminan `generated_at` y `worktree_path` de `ReviewPack` y del builder; `CliFlags`,
`SymbolsSectionContext` y `CanonicalPackPayload` se declaran en `src/types/*.types.ts`.

- *Alternativa considerada:* conservarlos (fuera del hash) como documentación del contrato.
  **Rechazada:** están documentados en el spec pero nunca se llenan; un campo que siempre falta se
  lee como bug del consumidor. Se eliminan y el test afirma que no existen.

### D5 — `submit_review`: salida tipada y wrappers documentados

La forma impresa `{id: number; state: ReviewState; html_url: string; comments: number}` vive en
`SubmitReviewPayload` (`src/types/tools/submit-review.types.ts`); `SubmitReviewResult` sigue
extendiendo `McpResult` como el resto de las tools.
`approve_pr`/`reject_pr` devuelven `{state}` (lo que ya hace el código) y el spec se alinea.

- *Alternativa considerada:* cambiar los wrappers para que devuelvan el id de la review.
  **Rechazada:** son tools deprecated; su salida actual `{state}` no tiene consumidor que pida el id
  (quien necesita el id usa `submit_review`). Alinear el spec al código no rompe a nadie.

### D6 — Ids honestos en tools inline

`Client.inlineComment` devuelve `{ review_id, comment_id }`; `comment_id` se resuelve con **una**
relectura de `GET /pulls/{n}/reviews/{id}/comments` y sólo se llena si hay coincidencia única
(coincidencia única por `path` y `body`). Si no se puede desambiguar: `comment_id: null` + `warning`, sin segundo
POST. Se conserva `id` como alias deprecated de `review_id`.

- *Alternativa considerada:* eliminar `id` y devolver sólo los dos ids nuevos. **Rechazada:** rompe
  a cualquier cliente de las tools deprecated que lea `id`; el alias mantiene la forma.
- *Alternativa considerada:* devolver `comment_id: null` siempre (sin relectura). **Rechazada:** el
  caso común (un solo comentario nuevo en la review) se puede resolver con una lectura extra y
  devuelve el id de verdad; el coste es un GET por llamada en tools deprecated.

## Risks

- *Riesgo:* el catch-all del adaptador puede ocultar stacks de errores de programador.
  *Mitigación:* `asToolError` conserva el mensaje; los errores de dominio ya son `ValidationError`.
- *Riesgo:* la relectura de comentarios para `comment_id` cambia el número de llamadas HTTP de las
  tools deprecated. *Mitigación:* es una sola lectura, sin retry; si falla, la tool devuelve
  `comment_id: null` con `warning` (la review ya quedó creada: no se reporta error para no invitar a
  duplicar); los tests afirman un POST por llamada.
- *Riesgo:* paginar `/reviews` en PRs enormes. *Mitigación:* tope `MAX_PAGE` (truncado silencioso; un
  PR normal sale entero en una llamada) y concurrencia ≤ 4 en el fan-out.

## Testing strategy

Vitest, un ciclo RED→GREEN→REFACTOR por comportamiento (cada requisito con al menos un test que
falla primero). Suites: `src/__tests__/index.test.ts` (registry, catch-all, 18 tools),
`src/__tests__/tools/validate-review.test.ts`, `src/__tests__/client.test.ts`,
`src/__tests__/tools/list-review-comments.test.ts`, `src/__tests__/review-pack.test.ts`,
`src/__tests__/tools/submit-review.test.ts`, `src/__tests__/tools/inline-comment.test.ts` y
`inline-suggestion.test.ts`. Gate: `pnpm typecheck && pnpm test && pnpm build` y
`openspec validate reconcile-review-contracts --strict`.
