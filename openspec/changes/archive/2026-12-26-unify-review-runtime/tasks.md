# Tasks — unify-review-runtime (F5)

## 1. Implementación

- [x] 1.1 `ReviewPackService` compartido tool/CLI (ARQ-15, D1)
  - Nuevos `src/review/pack-service.ts`, `src/types/review-service.types.ts`; `src/tools/get-review-pack.ts`, `src/cli/review-pack.ts`; tests `src/__tests__/review-cli.test.ts`, `review-pack.test.ts`.
  - `buildPack(query)` único; tool y CLI sólo adaptan entrada/salida; resolución de env sólo en `index.ts` / `main` del CLI.
  - Criterio: para el mismo head, la tool MCP y el CLI producen packs byte-idénticos (mismo `pack_hash` / `source_hash`); la tool no lee `process.env` (con env envenenado y ports inyectados usa los ports).

- [x] 1.2 Ports obligatorios en la ruta de review (ARQ-15, D2)
  - `src/tools/get-review-pack.ts`, `validate-review.ts`, `get-review-evidence.ts`, `src/review/pipeline.ts`, `src/review/publish.ts`; `src/types/review.types.ts`.
  - Criterio: un cliente falso inyectado satisface `ReviewPackClient`/`GiteaReviewPort` y las tools de la ruta de review (incluida `get_review_evidence`) nunca tocan `process.env`; el `TECOLOTE_SEAL_BASE_URL` de la ruta de publish se pasa como opción desde el composition root; `getBaseUrl()` viene del port (no de `process.env.GITEA_BASE_URL`); las 12 tools CRUD siguen con `Client` concreto; los handlers MCP no cambian su contrato.

- [x] 1.3 Retry por método (ARQ-8, D3)
  - `src/client.ts`; tests `src/__tests__/client.test.ts`.
  - Criterio: `POST /pulls/{n}/reviews` con 500 ⇒ **un solo** fetch; `PATCH` con 429 + `Retry-After` ⇒ reintenta respetando el header; `GET` con 500 ⇒ reintenta; `GET` con 429 ⇒ reintenta; la mutación 5xx propaga el error tipado sin reintento (el estado `unknown` de F3 cubre la publicación).

- [x] 1.4 `yaml-lite.ts` único (ARQ-11, D4)
  - Nuevo `src/review/yaml-lite.ts` (lexer + parser YAML mínimo: `stripYamlComments`, `splitTopLevel`, `findKeyColon`, `skipQuotedText`, `findBalancedEnd`, `yamlLineIndent`, `parseScalar`, `unquoteScalar`, `parseYamlOrJson`); `src/review/policy.ts` importa y re-exporta `parseYamlOrJson` del módulo único; `src/review/analyzers/eslint.ts` pierde sus 6 helpers YAML locales y usa los del módulo.
  - Tests golden en `review-policy.test.ts` y `review-analyzers-eslint.test.ts`: comentarios (`#` sólo al inicio o tras espacio, nunca dentro de comillas), comillas (`''` en simples, escapes en dobles), listas/mappings flow con comas, escapes y `#` entrecomillados, valores inválidos (bloque, tabs, línea sin colon), y los dos callers con la misma regla (caso divergente: `clave: a#b` ya no se trunca como comentario).
  - Verificación: `pnpm typecheck` ok, `pnpm test` → 60 archivos / 768 tests (759 + 9 goldens nuevos), `pnpm build` ok, `openspec validate --all --strict` 10 passed; sin dependencias YAML nuevas; `source_sha256` y hashes de policy intactos (test de `review-policy.test.ts` verde).

- [x] 1.5 `ReviewContext` con singleflight y reuso de worktree (ARQ-13 parcial, D5)
  - Nuevo `src/review/context.ts` (`ReviewContext` con `acquire()` por `(owner, repo, head_sha)`, `ReviewLease.dispose()` idempotente, `dispose()` de contexto, `withReviewLease()` y `defaultReviewContext` del proceso); `src/review/pack.ts` (`buildReviewPack`), `src/review/pipeline.ts`, `src/tools/validate-review.ts`, `src/tools/get-review-evidence.ts` adquieren el worktree por el contexto (deps `reviewContext` inyectable); tests nuevos en `src/__tests__/review-context.test.ts`.
  - Criterio cubierto: dos `acquire` concurrentes del mismo head ⇒ **un** clon y el mismo worktree; pack+validate anidados (misma corrida) ⇒ un clon; `dispose()` del lease idempotente y limpieza en `finally`; soltar un lease con otro vivo no limpia; heads distintos ⇒ clones y worktrees distintos; fallo del clon propaga a los llamadores y el siguiente acquire reintenta; `context.dispose()` suelta todo; el worktree sigue sin token en `.git/config` y el fallback `refs/pull/<n>/head` se mantiene (tests de `review-worktree.test.ts` verdes).
  - Integración por caller (review 367 F-2): `review-context.test.ts` suma 3 tests (cleanup que falla sale por `dispose()`, `baseSha` en la clave, `repo` sin `/` rechazado en `buildReviewPack`); `validate-review.test.ts` y `get-review-evidence.test.ts` prueban el `ReviewContextLike` espía (acquire con owner/repo/headSha reales, callback sobre `ctx.path`, lease liberado aunque el pack falle); `review-pipeline.test.ts` prueba pack+validate con un clon y dos corridas concurrentes del mismo head con un clon.
  - Verificación: `pnpm typecheck` ok, `pnpm test` → 61 archivos / 782 tests (768 + 14 nuevos), `pnpm build` ok, `openspec validate --all --strict` 10 passed.

## 2. Cierre

- [x] 2.1 Archive del change, CHANGELOG y gates de fase
  - `openspec archive unify-review-runtime` (delta aplicado a `openspec/specs/review-pack`, `pr-management`, `submit-review`, `review-verdict`); `CHANGELOG.md` `[Unreleased]`: Added (`ReviewContext`, `ReviewPackService.buildPack`, `src/review/yaml-lite.ts`) y Changed (retry por método en `Client`); READMEs sin cambios (no describen retry ni la orquestación del pack); `tasks.md` completo (1.1–1.5, 2.1).
  - Criterio: pre-archivo `openspec validate --all --strict` 10 passed, `pnpm typecheck` ok, `pnpm test` 61 archivos / 782 tests, `pnpm build` ok; post-archivo `openspec validate --all --strict` 9 passed (sin el change pendiente), `pnpm test` 782 tests y `pnpm build` ok.

**Aceptación F5:** tool y CLI comparten servicio y producen el mismo pack byte a byte; ninguna tool de review lee `process.env`; POST/PATCH no reintentan 5xx (sólo 429); un solo lexer YAML; un clon por (head, corrida); packs v1/v2 previos byte-idénticos; `openspec validate unify-review-runtime --strict` verde.
