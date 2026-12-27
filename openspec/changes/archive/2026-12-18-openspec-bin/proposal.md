## Why

Los repositorios con `openspec/` dependen de que el CLI `openspec` esté en el `PATH` del
proceso que corre tecolote. En servicios (Hermes gateway, systemd, GUI) ese `PATH` no
siempre incluye el directorio global de pnpm/npm donde quedó instalado el CLI, y hoy la
única salida es configurar el entorno a mano (p. ej. `mcp_servers.gitea.env.PATH`). Eso
es fricción para cualquiera que instale tecolote y no debería ser necesario.

## What Changes

- `src/review/specs.ts`: resolver el binario `openspec` antes de correr
  `openspec validate --all --strict` y `openspec list`:
  - `TECOLOTE_OPENSPEC_BIN` como override explícito si está definido y apunta a un
    archivo ejecutable;
  - si no, resolver la ruta absoluta de `openspec` en el `PATH` heredado y en los
    directorios globales estándar de pnpm/npm que existan (`PNPM_HOME`,
    `NPM_CONFIG_PREFIX`, `~/.local/share/pnpm`, `~/Library/pnpm`, `~/.npm-global/bin`,
    `%APPDATA%\npm`, `%LOCALAPPDATA%\pnpm`, entre otros por SO) y pasarla al runner
    (`execFile`) sin modificar el `PATH` del proceso hijo; no se ejecuta un
    `node_modules/.bin/openspec` del worktree, que en el clon aislado sólo podría venir
    commiteado por el autor del PR;
  - si nada lo resuelve, conservar `specs.status: unavailable` con el error y seguir
    devolviendo el resto del pack.
- `src/__tests__/review-specs.test.ts`: cubrir override explícito, directorio global de
  pnpm/npm fuera del PATH heredado, el caso ausente (`unavailable`) y la regresión de que
  un binario local del worktree es ignorado.
- `README.md` y `README.es.md`: documentar que `openspec` es opcional, que se encuentra
  automáticamente si se instaló con pnpm/npm y que `TECOLOTE_OPENSPEC_BIN` es el override
  para instalaciones especiales.
- Spec `review-pack`: requirement «OpenSpec CLI binary resolution» con sus escenarios.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `review-pack`: nuevo requirement «OpenSpec CLI binary resolution» para resolver el CLI
  `openspec` sin depender de que el `PATH` del servicio lo incluya.

## Impact

- `src/review/specs.ts`, `src/__tests__/review-specs.test.ts`, `README.md`, `README.es.md`.
- No cambia el contrato del ReviewPack ni el render: cuando el CLI no aparece, el pack
  sigue con `specs.status: unavailable` y el resto de secciones intacto.
- Elimina la necesidad de configurar `mcp_servers.gitea.env.PATH` o parches equivalentes
  en los scripts que invocan a tecolote.
