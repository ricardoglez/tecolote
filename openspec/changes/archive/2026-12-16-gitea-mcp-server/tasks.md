## 1. Project scaffolding

- [x] 1.1 Initialize Node.js/TypeScript project with `package.json` and `tsconfig.json` — existen en la raíz
- [x] 1.2 Install dependencies: `@modelcontextprotocol/sdk`, TypeScript, vitest, build tooling — en `package.json`; `pnpm build` (tsc) y `pnpm test` (vitest) corren
- [x] 1.3 Create directory structure: `src/tools/` and `src/__tests__/` — 13 tools en `src/tools/`, 19 archivos de test

## 2. Core infrastructure (TDD)

- [x] 2.1 RED: write tests for `src/errors.ts` — verify error formatting for auth, rate-limit, and not-found cases
- [x] 2.2 GREEN: implement `src/errors.ts` — typed error classes with MCP-friendly formatting
- [x] 2.3 REFACTOR: clean up error class hierarchy while tests stay green
- [x] 2.4 RED: write tests for `src/pagination.ts` — verify cursor encode/decode round-trips
- [x] 2.5 GREEN: implement `src/pagination.ts` — base64 page pointer encode/decode
- [x] 2.6 RED: write tests for `src/client.ts` — test auth header, 401/403/404/429/5xx error translation, retry logic
- [x] 2.7 GREEN: implement `src/client.ts` — Gitea API client with typed methods, retries, timeouts
- [x] 2.8 RED: test `errors.test.ts` y `client.test.ts` — un 403 produce `PermissionError` con el motivo que manda Gitea, nunca un `AuthError`
- [x] 2.9 GREEN: `PermissionError` en `src/errors.ts` y mapeo 401/403 separado en `client.ts`
  - Evidencia (10-dic-2026, corrida del padre): `pnpm vitest run src/__tests__/errors.test.ts src/__tests__/client.test.ts` → RED 2 fallos ("PermissionError is not a constructor") → GREEN 23/23. `pnpm test` → 16 suites verdes, 75 tests; `pnpm build` (tsc) exit 0. `openspec validate tecolote-sandbox --strict` → valid.
  - `integration.test.ts` sigue sin recolectar por el SDK ausente en `node_modules`: verificado como preexistente en un worktree de `main`, no lo introduce este cambio.

## 3. Pull request tools (TDD)

- [x] 3.1 RED: test `list_prs` — happy path, empty repo, pagination (next_cursor), invalid repo (404) — `tools/list-prs.test.ts`, 6 casos
- [x] 3.2 GREEN: implement `list_prs` tool with pagination and state filtering — `src/tools/list-prs.ts`
- [x] 3.3 RED: test `get_pr` — existing PR, non-existent PR — `tools/get-pr.test.ts`, 2 casos
- [x] 3.4 GREEN: implement `get_pr` tool returning full PR details — `src/tools/get-pr.ts`
- [x] 3.5 RED: test `get_pr_diff` — returns diff string, non-existent PR — `tools/get-pr-diff.test.ts`, 2 casos
- [x] 3.6 GREEN: implement `get_pr_diff` tool returning raw unified diff — `src/tools/get-pr-diff.ts`

## 4. Write tools (TDD)

- [x] 4.1 RED: test `create_pr` — creates PR returns number+URL, missing required field returns validation error — `tools/create-pr.test.ts`, 3 casos
- [x] 4.2 GREEN: implement `create_pr` tool with title/head/base/body — `src/tools/create-pr.ts`
- [x] 4.3 RED: test `comment_pr` — adds top-level comment returns id+URL, non-existent PR — `tools/comment-pr.test.ts`, 2 casos
- [x] 4.4 GREEN: implement `comment_pr` tool — `src/tools/comment-pr.ts`
- [x] 4.5 RED: test `inline_comment` — adds comment on file+line returns id, non-existent PR — `tools/inline-comment.test.ts`, 4 casos (incluye validación de `path` y `line`)
- [x] 4.6 GREEN: implement `inline_comment` tool — `src/tools/inline-comment.ts`
- [x] 4.7 RED: test `inline_suggestion` — adds suggestion on file+line returns id with suggestion block, non-existent PR — `tools/inline-suggestion.test.ts`, 2 casos
- [x] 4.8 GREEN: implement `inline_suggestion` tool — `src/tools/inline-suggestion.ts`

## 5. Review tools (TDD)

- [x] 5.1 RED: test `approve_pr` — returns state "approved", non-existent PR — `tools/approve-pr.test.ts`, 3 casos
- [x] 5.2 GREEN: implement `approve_pr` tool — `src/tools/approve-pr.ts`
- [x] 5.3 RED: test `reject_pr` — returns "changes_requested" with body, without body, non-existent PR — `tools/reject-pr.test.ts`, 3 casos
- [x] 5.4 GREEN: implement `reject_pr` tool — `src/tools/reject-pr.ts`

## 6. Server entry point (TDD)

- [x] 6.1 RED: test server startup — fails without token, fails without base URL, registers all tools, non-empty descriptions — `index.test.ts`, 4 casos (hoy espera 13 tools)
- [x] 6.2 GREEN: implement `src/index.ts` — register all tools, validate env vars, start stdio transport
- [x] 6.3 Add `scripts` to `package.json` for build, test, and start — `build`, `test`, `start` + `scripts/test-tool.sh`

## 7. Verification

- [x] 7.1 Run full test suite — all unit tests pass, no regressions — **93 tests** al cerrar este audit (11-dic-2026), medido sin el WIP ajeno de `pagination.test.ts`; `integration.test.ts` sigue sin recolectar por el SDK ausente (preexistente, verificado en worktree de `main`)
- [x] 7.2 Create `evals.xml` with 10 eval questions — **no aplica y se retira del alcance**: el spec de `pr-management` no menciona evals, salió del plan inicial y no se van a correr. Se deja escrito para que nadie lo vuelva a abrir como pendiente fantasma.
- [x] 7.3 Test server registration and tool listing with MCP Inspector — verificado por el canal que importa: se arrancó el binario compilado y se pidió `tools/list` por stdio (`initialize` → `notifications/initialized` → `tools/list`). Responde 13 tools con descripciones no vacías. El Inspector daría la misma lista por otra UI.
- [x] 7.4 Manual e2e test against a real Gitea instance — **parcial y a propósito**: contra `gitea.example.com` se ejercitaron `list_prs`, `get_pr`, `create_pr` (PRs #18/#19/#20/#22), `comment_pr` (comentario 1247), `update_pr` (#19) y `resolve_comment`/`unresolve_comment` (5 hilos del PR #16, verificado releyendo la API). Falta: `inline_suggestion` contra Gitea real, y `approve_pr`/`reject_pr`, que no se corren sobre un PR real sin que Ricardo lo pida. Queda abierta por eso, no por olvido. — **superado 16-dic-2026**: el e2e real se cubrió con las reviews v3 de tecolote contra Gitea real (PRs #66, #67 y #69 de `portfolio`, y #42 y #43 de este repo `tecolote-sandbox`; veredictos `comment`/`request_changes`, nunca `approve`); `inline_suggestion` está `[DEPRECATED]` y su caso lo cubre `submit_review` con `comments[]` (ejercitado en esos PRs); `approve_pr`/`reject_pr` no se corren sobre PRs del dueño por diseño human-in-the-loop; el resto del change ya vive en los specs canónicos (`pr-management`, `review-pack`, `review-verdict`, `review-threads`, `submit-review`, `update-pr`, `commit-status`).

## 8. Documentation

- [x] 8.1 Write `README.md` with setup, env vars, tool reference — existe y se actualizó (diagrama e2e + tools de resolve)
- [x] 8.2 Write `.mcp.json` entry for easy client configuration — existe en la raíz

## 9. Hallazgos del audit de escenarios (11-dic-2026)

Se recorrieron los 27 escenarios de `specs/pr-management/spec.md` contra el código. **26 ya estaban cubiertos** (código + test) y **uno no**: el timeout de red. Los checkboxes 1–8 estaban sin marcar aunque el trabajo existía; lo que sigue es el único hueco real que salió del audit.

- [x] 9.1 RED: tests del timeout — `errors.test.ts` (mensaje exacto del spec, `statusCode` 408, `kind`), `client.test.ts` (un `DOMException` tipo `TimeoutError` del fetch se convierte en `TimeoutError` con URL y segundos; respeta `timeoutMs`; **no** disfraza un `TypeError` de red) y `tools/list-prs.test.ts` (el mensaje del spec llega al cliente MCP)
- [x] 9.2 GREEN: `TimeoutError` en `src/errors.ts` + mapeo en `client.ts` (`isTimeoutError` alrededor del `fetch`, sin reintentar: ya esperamos el timeout completo)
  - Evidencia: RED con 5 fallos (`TimeoutError is not a constructor`, y los tres del cliente) → GREEN 43/43 en los tres archivos; suite **93 tests**; `tsc` exit 0.
  - Antes del fix el mensaje que salía era el de Node: `The operation was aborted due to timeout` (medido con un fetch a una IP que no responde), no el que el spec exige.
