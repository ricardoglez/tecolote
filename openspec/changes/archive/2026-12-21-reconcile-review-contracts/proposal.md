## Why

La revisión de arquitectura (ramas `review/arquitectura-2026-12-20-*`, plan en
`archivo-redactor`) encontró 19 hallazgos (ARQ-1..ARQ-19). Este change es la fase **F0
`reconcile-review-contracts`** del plan de integración local del autor (fuera del repo): cierra los bordes baratos y reversibles
antes de tocar diseño. Hoy: `src/index.ts` registra cada tool en dos estructuras y el handler no
tiene catch-all (ARQ-16, ARQ-9); `validate_review` deja `extractPrSummary` fuera del try y no pasa
`prNumber` al worktree (ARQ-2 parcial); `list_review_comments` hace N+1 sin paginar (ARQ-10); el
pack declara `generated_at`/`worktree_path` que nunca se llenan y hay tipos inline (ARQ-18, ARQ-19);
`submit_review` imprime un payload que su tipo no declara y `docs/evals.xml` quedó en 9 tools (ARQ-14);
e `inline_comment`/`inline_suggestion` devuelven como `id` el id de la **review**, no del comentario (ARQ-5).

## What Changes

- **Registry único de tools + catch-all del handler** (`src/index.ts`, nuevo
  `src/types/tool-registry.types.ts`): un arreglo de definiciones (`name`, `description`,
  `inputSchema`, `inputJsonSchema`, `handler`; el adaptador MCP envuelve el handler
  en try/catch → `asToolError`; se elimina `inputSchemasByName`. (ARQ-16, ARQ-9; sin
  `TPayload`/`outputSchema` en F0, ver D1)
- **`validate_review`**: `extractPrSummary(pr)` dentro del try; `prNumber` a `withWorktree` en la
  rama automática. (ARQ-2 parcial, ARQ-9)
- **`list_review_comments`**: `GET /repos/{owner}/{repo}/pulls/{number}/reviews` paginado (`page`/`limit`,
  tope `MAX_PAGE`) con fan-out acotado (concurrencia ≤ 4) en `src/client.ts`; la tool devuelve el
  envelope `{comments}` en una llamada. (ARQ-10)
- **Pack sin campos muertos**: se eliminan `generated_at` y `worktree_path` de tipos y builder; los
  tipos inline (`CliFlags`, `SymbolsSectionContext`, `CanonicalPackPayload`) pasan a `*.types.ts`.
  (ARQ-18, ARQ-19)
- **`submit_review`**: salida tipada (`{id, state, html_url, comments}`) en
  `src/types/tools/submit-review.types.ts`; wrappers `approve_pr`/`reject_pr` documentados como
  `{state}`; `docs/evals.xml` a 18 tools; README aclara que `submit_review` es primitiva low-level.
  (ARQ-14)
- **Ids honestos en `inline_comment` / `inline_suggestion`**: devuelven `review_id` y `comment_id`
  (resuelto con **una** relectura de los comentarios de la review y coincidencia única; si no,
  `comment_id: null` + `warning`, sin segundo POST); `id` queda como alias deprecated de `review_id`.
  (ARQ-5)

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `pr-management`: ids de `inline_comment`/`inline_suggestion`; estados UPPER_CASE de `approve_pr`/`reject_pr`.
- `submit-review`: salida tipada de `submit_review`; wrappers devuelven `{state}`.
- `review-threads`: paginación y concurrencia acotada en `list_review_comments`.
- `review-pack`: el pack no expone campos volátiles muertos.
- `review-verdict`: errores de PR summary en `validate_review` como tool error, no promesa rechazada.

## Impact

- Código: `src/index.ts`, `src/client.ts`, `src/tools/{validate-review,list-review-comments,submit-review,inline-comment,inline-suggestion}.ts`,
  `src/types/review.types.ts`, `src/types/tools/*`, `src/review/pack.ts`, `src/cli/review-pack.ts`,
  `src/review/symbols.ts`, nuevos `src/types/tool-registry.types.ts` y tipos extraídos; tests en
  `src/__tests__/**`.
- Docs: `docs/evals.xml`, `README.md` (y `README.es.md` si la frase cambia).
- No cambia el núcleo determinista (`gate.ts`, `validate.ts` en lo sustancial, `render.ts`,
  `canonical.ts`) ni el número de tools (sigue en 18).
- Ruptura deliberada y acotada: el campo `id` de las tools inline (deprecated) pasa a ser alias de
  `review_id` y se añade `comment_id` (puede ser `null`).
- Reversible: cambios locales; sin migración de datos ni de formato del Review/ReviewPack.
