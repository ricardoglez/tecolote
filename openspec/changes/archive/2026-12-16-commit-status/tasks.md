## 1. Types

- [x] 1.1 `CommitStatusResponse` (`context`, `status`, `description`, `target_url`) y `CombinedStatusResponse` (`sha`, `state`, `total_count`, `statuses`) en `src/types/client.types.ts`
  - Verificado: `statuses: CommitStatusResponse[] | null` (Gitea devuelve `null` sin checks; medido en E2E)
- [x] 1.2 `src/types/tools/commit-status.types.ts` con `GET_COMMIT_STATUS_NAME`, `GET_COMMIT_STATUS_DESCRIPTION`, schema Zod (`.extend()` sobre `repoIdentifierSchema` con `ref`), `zodToJsonSchema` y los tipos de args/resultado

## 2. Client Layer

- [x] 2.1 RED: test de `client.getCommitStatus` — `GET /repos/octo/test-repo/commits/abc123/status` y devuelve el `CombinedStatusResponse`
  - Verificado: `src/__tests__/client.test.ts` (junto con la tool: 2 archivos, 44 tests verdes)
- [x] 2.2 GREEN: `getCommitStatus(owner, repo, ref)` en `src/client.ts`
- [x] 2.3 RED: 404 → `NotFoundError` y 403 → `PermissionError` en ese endpoint
  - Verificado: dos tests nuevos en `src/__tests__/client.test.ts` (suite completa verde, 132 tests)

## 3. Tool

- [x] 3.1 RED: `getCommitStatus` delega en `client.getCommitStatus` y devuelve `{ref, sha, state, total_count, statuses: [{context, status, description, target_url}]}`
  - Verificado: `src/__tests__/tools/get-commit-status.test.ts`; E2E real sobre `cb02a7c` (PR #28) devolvió exactamente esas cuatro llaves por status
- [x] 3.2 GREEN: `src/tools/get-commit-status.ts` con `ok(...)` y `asToolError(error, { notFoundMessage })` que nombra el ref
- [x] 3.3 RED: el schema rechaza `ref: ""` y la ausencia de `ref`
- [x] 3.4 RED: `NotFoundError` → `isError: true` con el ref y "not found"
  - Verificado en E2E: `Commit deadbeefdeadbeefdeadbeefdeadbeefdeadbeef not found in example/tecolote-sandbox.`
- [x] 3.5 RED: commit sin statuses → resultado exitoso con `state: "pending"`, `total_count: 0` y `statuses: []`
- [x] 3.5b RED: Gitea devuelve `statuses: null` (medido contra la API real) → la tool responde `statuses: []` sin fallar
  - Hallado por el E2E del binario compilado (`Cannot read properties of null (reading 'map')`), corregido normalizando con `?? []` y con test que mockea `statuses: null`; E2E sobre `example/portfolio@815f69a6a6` → `pending`, `0`, `[]`

## 4. Registration

- [x] 4.1 `get_commit_status` en `toolRegistrations` **y** en `inputSchemasByName` de `src/index.ts`
- [x] 4.2 `EXPECTED_TOOL_NAMES` a 16 tools en `src/__tests__/index.test.ts` **y** en la lista hardcodeada de `src/__tests__/integration.test.ts`
  - Verificado: `pnpm test` → `Test Files 22 passed (22)` / `Tests 132 passed (132)`

## 5. Documentation

- [x] 5.1 README.md: fila `get_commit_status` en la tabla de tools; README.es.md: fila equivalente en «Tools disponibles»
- [x] 5.2 `scripts/test-tool.sh`: caso `get-commit-status` y su línea de uso en el header
  - Verificado: `bash -n scripts/test-tool.sh` exit 0

## 6. Final Verification

- [x] 6.1 `pnpm test` — suite completa verde
  - Evidencia (sesión principal, 14-dic-2026): `Test Files 22 passed (22)` / `Tests 132 passed (132)` (eran 123 antes del change)
- [x] 6.2 `pnpm build` y `pnpm typecheck` en 0
  - Evidencia: `tsc --noEmit -p tsconfig.json` exit 0; `tsc` exit 0
- [x] 6.3 `openspec validate commit-status --strict` válido
  - Evidencia: `Change 'commit-status' is valid`
- [x] 6.4 `tools/list` del binario compilado — 16 tools, `get_commit_status.required = [owner, repo, ref]`
  - Evidencia: probe JSON-RPC por stdio contra `dist/index.js`: 16 `inputSchema`; `get_commit_status.required = [owner, repo, ref]`
- [x] 6.5 E2E contra Gitea real: `get_commit_status` sobre el head de un PR con CI en verde y sobre un ref inexistente
  - Evidencia (probe contra `dist/index.js` con token de prueba): `example/tecolote-sandbox@cb02a7c` → `state: success`, `total_count: 1`, status `CI / typecheck + tests + build (pull_request)`; `example/portfolio@815f69a6a6` (sin CI) → `pending`, `0`, `statuses: []`; ref `deadbeef…` → `isError: true`, mensaje con ref y repo
- [x] 6.6 Diff revisado: sólo los archivos del design; sin symlinks ni archivos fuera del encargo
  - Evidencia: `git diff --check` exit 0; 12 archivos (3 nuevos, 9 modificados), todos en la lista cerrada del brief

> Nota de honestidad: el ciclo RED/GREEN no se corrió comportamiento por comportamiento (tests e
> implementación se escribieron en el mismo pase). El E2E contra la API real encontró un caso que
> los unitarios no veían: Gitea responde `statuses: null` cuando no hay checks. Se corrigió con
> un test nuevo y se volvió a correr todo el gate.
