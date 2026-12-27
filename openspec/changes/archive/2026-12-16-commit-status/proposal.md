## Why

El revisor (y cualquier agente que use tecolote) necesita saber si el CI del commit que está
revisando pasó antes de opinar. Hoy ninguna tool expone ese dato: `get_pr` trae el estado del PR,
no el de sus checks, así que el agente termina consultando la API de Gitea por fuera del contrato
del MCP —o revisando a ciegas—.

Gitea expone `GET /repos/{owner}/{repo}/commits/{ref}/status` (CombinedStatus). Medido contra la
instancia (Gitea 28.4.0, `gitea.example.com`, 14-dic-2026):

| Petición | Resultado |
|---|---|
| `GET .../commits/main/status` | 200; `state: success`, `sha`, `total_count: 1`; `statuses[0] = {context: "CI / typecheck + tests + build (push)", status: "success", description: "Successful in 20s", target_url: "/octo/.../actions/runs/439/jobs/1284"}` |
| `GET .../commits/cb02a7c/status` (sha corto) | 200; el ref se resuelve igual que una rama |
| `GET .../commits/<commit sin CI>/status` | 200; `state: pending`, `total_count: 0`, `statuses: null` |
| `GET .../commits/<sha inexistente>/status` | 404 — `object does not exist` |

## What Changes

- **NEW** tool `get_commit_status(owner, repo, ref)` — devuelve el estado combinado de CI de un
  commit o ref: `{ref, sha, state, total_count, statuses: [{context, status, description, target_url}]}`
- Sin cambios en las tools existentes.

## Capabilities

### New Capabilities

- `commit-status`: lectura del estado combinado de CI de un commit (`GET /commits/{ref}/status`)
  para un repositorio de Gitea.

### Modified Capabilities

- Ninguna.

## Impact

- `src/types/client.types.ts` — **NEW** `CommitStatusResponse`, `CombinedStatusResponse`
- `src/types/tools/commit-status.types.ts` — **NEW** (nombre, descripción, schema Zod, tipos)
- `src/client.ts` — método `getCommitStatus()`
- `src/tools/get-commit-status.ts` — **NEW**
- `src/index.ts` — registro en `toolRegistrations` **e** `inputSchemasByName`
- `src/__tests__/tools/get-commit-status.test.ts` — **NEW**
- `src/__tests__/client.test.ts` — tests del método HTTP (path, 404/403)
- `src/__tests__/index.test.ts`, `src/__tests__/integration.test.ts` — listas esperadas a 16 tools
- `README.md`, `README.es.md`, `scripts/test-tool.sh`
