## 1. Types & Enums

- [x] 1.1 RED: test que verifica los valores del enum `PrState` (`Open = "open"`, `Closed = "closed"`)
- [x] 1.2 GREEN: `PrState` + `prStateField` (`z.nativeEnum(PrState).optional()`) en `src/types/pr.types.ts`
- [x] 1.3 `src/types/tools/update-pr.types.ts` con `UPDATE_PR_NAME`, `UPDATE_PR_DESCRIPTION`, `updatePrInputSchema` (`.extend()` sobre `prIdentifierSchema`), `updatePrInputJsonSchema`, `UpdatePrArgs`, `UpdatePrResult`

## 2. Client Layer

- [x] 2.1 RED: test de `client.updatePR` con `method: 'PATCH'`, URL `/repos/octo/test-repo/pulls/42` y headers
- [x] 2.2 GREEN: verbo `patch(path, body)` que reusa `this.request('PATCH', ...)`
- [x] 2.3 RED: payload parcial — con sólo `title` el body NO incluye `body` ni `state`
- [x] 2.4 GREEN: `updatePR()` arma el payload con `!== undefined` por campo y devuelve `{ number, title, state, html_url }`
- [x] 2.5 RED: `body: ""` → el payload DEBE llevar `{"body": ""}`
- [x] 2.6 GREEN: `UpdatePrFields` / `UpdatePrResponse` en `src/types/client.types.ts`

## 3. Tool

- [x] 3.1 RED: `updatePr` con `body` delega en `client.updatePR` y devuelve `{number,title,state,url}`
- [x] 3.2 GREEN: `src/tools/update-pr.ts` (validación "al menos uno" → `ValidationError`; `ok(...)`/`asToolError`)
- [x] 3.3 RED: sin campos lanza `ValidationError` y NO llama al client
- [x] 3.4 RED: `NotFoundError` → mensaje con `#42` y "not found"

## 4. Registration

- [x] 4.1 `update_pr` registrado en `toolRegistrations` e `inputSchemasByName` de `src/index.ts`
- [x] 4.2 `EXPECTED_TOOL_NAMES` actualizado (11 tools) en `src/__tests__/index.test.ts`

## 5. Documentation

- [x] 5.1 README.md: fila `update_pr` en la tabla de tools
- [x] 5.2 `scripts/test-tool.sh`: caso `update-pr` + línea de uso

## 6. Final Verification

- [x] 6.1 `pnpm test` — **evidencia (sesión principal, 23-oct-2026):** `Test Files 1 failed | 16 passed (17)` / `Tests 74 passed (74)`. El único fallo es `src/__tests__/integration.test.ts`, **preexistente y ajeno**: no resuelve `@modelcontextprotocol/sdk/client/index.js` (`ls node_modules/@modelcontextprotocol/sdk/client/` → no existe; último commit del archivo `fb3bb9d`). `update-pr.test.ts` pasa 9/9.
- [x] 6.2 `pnpm build` — **evidencia:** `tsc` termina con `BUILD_EXIT=0`, sin errores.
- [x] 6.3 Diff revisado: sólo los archivos del design; sin symlinks ni archivos fuera del encargo (verificado con `git status --short` y `find -type l`).
- [x] 6.4 Prueba E2E contra Gitea real: `update_pr` editando la descripción de este mismo MR (PATCH real, no mock). **Evidencia (23-oct-2026, MR #17):** 6/6 PASS — (A) `body` solo → body cambió, `title`/`state` intactos; (B) `state:"closed"` → cerrado con body intacto; (B2) `state:"open"` → reabierto; (C) `body:""` → descripción vaciada, título intacto; (D) restauración; (E) sin campos → `ValidationError: Missing required fields: at least one of title, body, state` por canal JSON-RPC, sin petición HTTP. Cada paso se confirmó releyendo el PR por la API. La descripción final del MR se escribió con la propia tool.

> Nota de honestidad: los ciclos RED los ejecutó el agente `coder` dentro de la sesión de opencode; no capturé su salida en rojo. La evidencia de la sesión principal es la suite verde + el build + el schema JSON compilado (`state: {enum: ["open","closed"]}`, `required: [owner, repo, number]`) + la prueba E2E del punto 6.4.
