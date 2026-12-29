## Why

La revisión de arquitectura local del autor (fuera del repo) dejó abiertos **ARQ-15**, **ARQ-13**
(parcial), **ARQ-11** y **ARQ-8**: la tool MCP y el CLI construyen packs por su cuenta, la ruta de
review toca `process.env` en medio de la lógica, el retry del cliente reintenta mutaciones 5xx que
pudieron aplicarse, hay dos lexers YAML-lite distintos (policy y eslint) y una misma corrida
(pack + validate) clona el repo dos veces.

- **ARQ-15**: `get_review_pack` (tool) y `tecolote-review-pack` (CLI) duplican la orquestación y no
  hay garantía de paridad byte a byte; las tools de review leen `process.env` (`GITEA_BASE_URL`,
  `TECOLOTE_OPENSPEC_BIN`) en lugar de recibir ports del composition root.
- **ARQ-8**: `Client` reintenta todo `5xx` hasta 3 veces; un `POST /pulls/{n}/reviews` que sí se
  aplicó y devolvió 500 se reenvía y puede duplicar la review (el estado `unknown` de F3 existe
  justo para no reintentar a ciegas).
- **ARQ-11**: `policy.ts` y `eslint.ts` mantienen dos interpretaciones distintas del subconjunto
  YAML (comillas, escapes, listas, comentarios) que ya divergen entre sí.
- **ARQ-13 (parcial)**: `pack.ts` y `validate-review.ts` clonan el repo por separado; dos llamadas
  concurrentes al mismo head hacen dos clones.

Este change es la fase **F5 `unify-review-runtime`** del plan de integración local del autor (fuera del repo): un solo runtime de
pack para tool y CLI, ports obligatorios en la ruta de review, retry sólo en lecturas, un solo
lexer YAML-lite y un `ReviewContext` con singleflight por `(owner, repo, head_sha)`.

## What Changes

- **`ReviewPackService` compartido** (`src/review/pack-service.ts`, `src/types/review-service.types.ts`):
  `buildPack(query)` único para `get_review_pack` y `tecolote-review-pack`; la resolución de env
  (`GITEA_BASE_URL`, `GITEA_TOKEN`, `TECOLOTE_OPENSPEC_BIN`) queda sólo en `index.ts` / `main` del
  CLI.
- **Ports en la ruta de review**: las tools de review se tipan contra `ReviewPackClient` /
  `GiteaReviewPort` (que `Client` satisface) y reciben las dependencias del composition root; las
  12 tools CRUD siguen con `Client` concreto.
- **Retry por método** (`src/client.ts`): `429` se reintenta en cualquier método (respetando
  `Retry-After`); `5xx` sólo en lecturas (`GET`), nunca en `POST`/`PATCH` (el estado `unknown` de F3
  cubre las mutaciones inciertas).
- **`yaml-lite.ts` único** (`src/review/yaml-lite.ts`): un solo lexer del subconjunto YAML para
  `policy.ts` y `eslint.ts`, sin dependencia YAML nueva.
- **`ReviewContext` con singleflight y reuso de worktree** (`src/review/context.ts`):
  `acquire({owner, repo, head_sha, token})` comparte un clon por head en la corrida, con lease y
  `dispose()` idempotente en `finally`; `pack` y `validate_review` de una misma corrida usan un solo
  clon.
- **Spec deltas**: `review-pack` (requisito nuevo `Shared review pack service`), `pr-management`
  (`Error handling` con retry por método), `submit-review` (requisito nuevo `Mutations are not
  retried on server errors`), `review-verdict` (requisito nuevo `Shared review context per head`).

## Impact

- Capabilities afectadas: `review-pack`, `pr-management`, `submit-review`, `review-verdict`.
- Sin tools nuevas (siguen 20) ni cambios en el esquema de entrada/salida de las tools.
- Cambio observable: menos clones por corrida; `POST`/`PATCH` con `5xx` ya no se reenvían solos; el
  formato de packs no cambia (mismos hashes); tool y CLI dan el mismo pack byte a byte.
- Reversible: sí — refactor interno con la suite como red; sin cambios de contrato externo.

## Non-Goals

- No se cambia el formato del pack, sus hashes ni las reglas de `validateReview` / gate / renderer.
- No se persiste la tienda de publicaciones ni la caché (F6) ni se agregan tools nuevas.
- No se toca el retry de `429` ni la política de backoff actuales.
