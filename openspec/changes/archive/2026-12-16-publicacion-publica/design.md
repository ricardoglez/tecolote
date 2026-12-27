# Design: Publicación abierta

## D1 — El nombre cambia a `gitea-pr-mcp`

El nombre anterior era genérico y ya estaba tomado por varias implementaciones. El nombre nuevo pone el
énfasis donde está la diferencia: **PR**. No se renombra el directorio ni el remote, sólo el paquete: el
nombre del repo puede seguir siendo el interno, el paquete es lo que la gente instala.

## D2 — Gitea es la fuente de verdad, GitHub es espejo

El desarrollo sigue en Gitea (PRs, OpenSpec, CI propio). GitHub recibe un push de `main` cuando se decide
publicar una versión. Alternativa descartada: mover el desarrollo a GitHub, que rompería el flujo actual
—y la razón por la que este repo existe— sólo para ganar visibilidad.

Consecuencia práctica: **dos** workflows de CI, uno por espejo, con los mismos tres pasos. El de GitHub
usa `pnpm/action-setup` y caché; el de Gitea, el contenedor de node que ya usa este runner.

## D3 — README en inglés, español preservado

La audiencia de GitHub no lee español, y el contenido en español ya está bien escrito: se conserva tal
cual como `README.es.md`, con un enlace cruzado en ambos. Reescribir en inglés y **no** traducir a la vez
evita que una versión se quede atrás en silencio.

## D4 — Los scopes del token son documentación obligatoria

Gitea contesta `403 required=[write:issue]` cuando falta un scope, y el MCP lo reporta como error de
autenticación. Documentar la tabla de scopes no es amabilidad: es la diferencia entre cinco minutos y una
tarde de diagnóstico. Se documenta también que un repo privado devuelve `Repository not found` hasta que
el usuario del token es colaborador.

## D5 — El test de integración no cargaba, y eso escondía otro fallo

`integration.test.ts` importaba `@modelcontextprotocol/sdk/client/index.js`. El SDK 1.30 sólo expone
`./client` (y un wildcard por `./*`), así que el archivo **no se cargaba** y vitest lo reportaba como
«1 failed» sin ejecutar ninguna de sus pruebas. Al alinearlo con `index.test.ts`, el archivo carga y
revela que su aserción también estaba vieja: esperaba 9 tools cuando el servidor expone 13.

Se corrige en dos partes:

1. specifiers alineados con el SDK (`./client`, `./inMemory`);
2. el conteo mágico `toHaveLength(9)` se sustituye por la **lista completa** de nombres, que es la que
   falla cuando una tool desaparece por accidente — un número solo diría «cambió», no «cuál».

## D6 — Shebang para que `bin` funcione

`package.json` declara `bin: { "gitea-pr-mcp": "dist/index.js" }`, pero `src/index.ts` no tenía shebang, y
`tsc` no lo inventa: el ejecutable instalado arrancaría sin intérprete. Se agrega `#!/usr/bin/env node`
como primera línea, que `tsc` preserva.

## D7 — npm queda fuera, explícitamente

Publicar en npm implica nombre libre, cuenta y compromiso de versiones. El paquete se deja **listo**
(`bin`, `files`, `engines`, `exports` implícito por `main`/`type`) y la decisión se toma cuando el repo
tenga uso. Documentarlo aquí evita que en tres meses parezca un olvido.
