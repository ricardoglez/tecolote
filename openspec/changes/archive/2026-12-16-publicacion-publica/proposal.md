# Proposal: Publicar el servidor como proyecto abierto (GitHub espejo)

## Why

El repo vive hoy en una instancia privada de Gitea: nadie más puede usarlo, ni leerlo. Al mismo tiempo
existen al menos cuatro servidores MCP para Gitea en GitHub (el oficial en Go, uno con ~400 tools
auto-generadas, y dos más), así que publicar «otro MCP de Gitea» no aporta nada por sí solo.

Lo que **sí** es distinto aquí es el enfoque: 13 tools modeladas alrededor del **review** — comentarios
inline anclados a líneas del diff, hilos que se resuelven, paginación por cursor y errores tipados — y no
un volcado de CRUD generado. Ese ángulo merece un README para desconocidos, licencia y CI visible.

Además hay dos defectos que estorban a cualquiera que clone hoy: **la suite de pruebas no carga completa**
(`integration.test.ts` importa un subpath que el SDK 1.30 no exporta) y el paquete **no puede instalarse
como binario** (sin `bin` ni shebang).

## What Changes

- `LICENSE` (MIT) y `license` en `package.json`.
- **README en inglés** para la audiencia de GitHub, conservando el español como `README.es.md`; se elimina
  la única referencia a una instancia privada y se agrega la sección de **scopes del token**.
- Metadatos de paquete: nombre `tecolote`, `description`, `keywords`, `repository`, `homepage`,
  `bugs`, `bin`, `files`, `engines` y script `typecheck`.
- **Shebang** en `src/index.ts` para que el binario instalado ejecute.
- **Fix del test de integración**: specifiers alineados con el SDK (`@modelcontextprotocol/sdk/client`,
  `.../inMemory`) y el conteo mágico `9` reemplazado por la lista completa de tools.
- Workflow de CI en los dos espejos (`.gitea/workflows/ci.yml` y `.github/workflows/ci.yml`).

## Capabilities

| Capability | Description |
|---|---|
| `distribucion` | El repo se puede usar, auditar y correr fuera de su instancia de origen: licencia, README para terceros, metadatos instalables, suite verde y CI visible |

## Non-Goals

- **Publicar en npm.** El paquete queda listo (`bin`, `files`, `engines`), pero publicar exige nombre
  libre, cuenta npm y compromiso de versiones. Se decide aparte.
- Cambiar comportamiento de las tools o agregar nuevas.
- El revisor autónomo (`reviewd`): eso es otro change.
- Traducir la documentación interna (changes de OpenSpec, comentarios de código).

## Success Criteria

- Un clon limpio corre `pnpm install && pnpm typecheck && pnpm test && pnpm build` en verde, sin tocar
  nada y sin variables de entorno.
- `pnpm test` reporta **19 archivos y 88 tests**, ninguno saltado.
- No queda ninguna referencia a `erre.local`, rutas `/home/...`, ni tokens en el árbol ni en la historia.
- Existe `LICENSE` y `package.json` declara `"license": "MIT"`.
- El CI de los dos espejos corre los mismos tres pasos y queda verde en el primer push.
