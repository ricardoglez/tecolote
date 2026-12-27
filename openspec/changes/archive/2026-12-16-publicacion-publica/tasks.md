# Tasks: publicacion-publica

## 1. Licencia y metadatos de paquete

- [x] 1.1 `LICENSE` MIT en la raíz del repo
- [x] 1.2 `license`, `author`, `description`, `keywords`, `homepage`, `repository`, `bugs` en `package.json`
- [x] 1.3 Campos de publicación: `bin` (`tecolote-mcp` → `dist/index.js`), `files` y `engines`
- [x] 1.4 Script `typecheck` para el CI
- [x] 1.5 Shebang en `src/index.ts` para que el binario instalado ejecute

## 2. Identidad del proyecto

- [x] 2.1 Renombre a **`tecolote`** en `package.json`, el `bin`, el README y el proposal (el plan original decía `gitea-pr-mcp`, que nunca fue el nombre real)

## 3. README para terceros

- [x] 3.1 `README.md` en inglés, escrito para quien nunca vio el repo
- [x] 3.2 `README.es.md` conserva la versión en español
- [x] 3.3 Se elimina la referencia a la instancia privada de Gitea y se agrega la sección de **scopes del token**
- [x] 3.4 Se conserva el diagrama e2e del flujo de review (Mermaid) que entró con las tools de resolve
- [x] 3.5 Conteo de tests del README al día: **99** (decía 88)

## 4. Suite completa en verde

- [x] 4.1 `integration.test.ts` con los specifiers que el SDK sí exporta (`@modelcontextprotocol/sdk/client`, `…/inMemory`)
- [x] 4.2 El conteo mágico `9` reemplazado por la lista completa de tools
  - Evidencia (11-dic-2026, sobre `main` `9ed2c29`): `pnpm test` → **19/19 suites, 99 tests**. En `main` antes de este PR: 18 verdes + `integration.test.ts` sin recolectar. Este PR destraba la suite.

## 5. CI visible en los dos espejos

- [x] 5.1 `.gitea/workflows/ci.yml` — typecheck + tests + build
- [x] 5.2 `.github/workflows/ci.yml` — el mismo gate para el espejo público

## 6. Fuera de alcance (del proposal)

- [x] 6.1 Publicar en npm: el paquete queda listo (`bin`, `files`, `engines`), pero publicar exige nombre libre, cuenta y compromiso de versiones. Se decide aparte. — **transferido 16-dic-2026** al lanzamiento (P2 del plan: lo publica el dueño; nombre `tecolote` sin scope).
- [x] 6.2 El revisor autónomo (`reviewd`): es otro change. — **fuera de alcance** (el producto es self-hosted; decisión del grill).

## Notas

Este change no lleva deltas en `specs/` a propósito (tooling, licencia y documentación): va con `skip_specs: true`, que es lo que pide el propio validador cuando el cambio no toca comportamiento. Sin eso, `openspec validate --all --strict` falla por «Change must have at least one delta».
