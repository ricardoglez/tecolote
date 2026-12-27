## Why

El servidor puede crear PRs y comentarlos, pero no puede **corregir** lo que ya escribió: si un MR sale con una descripción pobre (sin contexto, sin pasos de verificación, con el template a medias) la única salida es cerrarlo y abrir otro, perdiendo la discusión y los reviews. Gitea sí permite editar un PR con `PATCH /repos/{owner}/{repo}/pulls/{index}`; el `Client` no tiene ni un verbo `patch()`.

## What Changes

- **NEW** tool `update_pr` — edita `title`, `body` (descripción) y `state` (`open`/`closed`) de un PR existente vía `PATCH /pulls/{index}`
- **NEW** verbo `patch()` en el `Client` (hoy sólo hay `get`, `getText`, `post`)
- **NEW** enum `PrState` compartido en `src/types/pr.types.ts`
- Update README (tabla de tools) y `scripts/test-tool.sh` (caso `update-pr`)
- Sin cambios en las tools existentes; nada se depreca

## Capabilities

### New Capabilities

- `update-pr`: Tool que edita los campos mutables de un PR existente (título, descripción, estado). Mapea 1:1 a `PATCH /repos/{owner}/{repo}/pulls/{index}`.

### Modified Capabilities

- Ninguna. `create_pr`, `comment_pr`, `submit_review` y los wrappers de review quedan intactos.

## Impact

- `src/client.ts` — nuevo verbo `patch()` + método `updatePR()`
- `src/types/pr.types.ts` — enum `PrState` + campo Zod `prStateField`
- `src/types/tools/update-pr.types.ts` — **NEW** (schemas Zod, nombre, descripción, tipos)
- `src/tools/update-pr.ts` — **NEW**
- `src/index.ts` — registrar `update_pr` en `toolRegistrations` e `inputSchemasByName`
- `src/__tests__/tools/update-pr.test.ts` — **NEW**
- `src/__tests__/client.test.ts` — tests del verbo `patch()` / `updatePR()`
- `src/__tests__/index.test.ts` — agregar `update_pr` a `EXPECTED_TOOL_NAMES`
- `README.md`, `scripts/test-tool.sh` — documentación y arnés manual
