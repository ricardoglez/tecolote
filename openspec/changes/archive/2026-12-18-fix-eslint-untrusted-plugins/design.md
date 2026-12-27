# Diseño — analizadores sin confiar en el PR (TC-01)

## Resolución de plugins/`extends` de ESLint

Hoy: el adapter valida configs de datos (`shouldRejectConfig` / detección de config ejecutable),
pero `resolveDependencies`/`dependenciesMissing` da por instalada la dependencia si existe
`node_modules/` en el worktree, y `eslint --no-eslintrc --config <config>` carga el plugin desde ahí.

Propuesta (a implementar en el MR de código, no aquí):

- **Política única y cerrada**: la config del PR se acepta sólo con **reglas core de ESLint y el
  parser incluido (`espree`)** — `extends` permitido únicamente `eslint:*` (`eslint:recommended`,
  etc.); `plugins`/`processor` prohibidos; `parser` ausente o `espree`. Cualquier otro valor →
  el adapter se marca `skipped` en `coverage` con la razón y **no se ejecuta ESLint** (el pack sigue
  válido). No hay allowlist ni `NODE_PATH` configurable: una sola regla determinista.
- **Si el árbol del head trae `node_modules/`** → `skipped` con la razón, sin ejecutar ESLint
  (cubre `node_modules` que no venga en el diff pero sí en la rama).
- **No ejecutar binarios resueltos dentro del worktree** (`eslint`, `tsc`, etc.): resolver el
  binario del proyecto de tecolote, no del clone.
- *Alternativa considerada*: descartar toda configuración del PR y correr sólo `.tecolote.yaml` —
  se rechaza porque pierde la señal de lint del PR; config del PR con reglas core la conserva.
- *Alternativa considerada*: allowlist de paquetes npm permitidos — se rechaza por ser una lista
  que hay que mantener y que un config puede sortear con un paquete homónimo; reglas core no.

### Alternativas consideradas

- *Contenedor aislado sin secretos ni red*: buena defensa en profundidad, pero este change no lo
  implementa (no hay runtime de contenedores en el host del revisor hoy); queda en el reporte como
  recomendación. No sustituye quitar el token del remote.
- *Sólo quitar `GITEA_TOKEN` del remote*: reduce el impacto pero no evita el RCE; se hace igual
  (requisito B).
- *Sólo bloquear `git add` de `node_modules` en el diff*: insuficiente si el clone ya trae
  `node_modules` de la rama o si el config referencia un plugin publicado instalado por otra vía.

## Token fuera del worktree

Hoy `worktree.ts` construye el remote con `withToken` (`GITEA_TOKEN` en la URL) y el clone lo
persiste en `.git/config`.

Propuesta:

- Clonar/fetchear con credenciales sólo en el entorno (p. ej. `git -c credential.helper=` +
  `http.extraHeader` con el `Authorization` en la variable de entorno del proceso git) o reescribir
  el remote a una URL sin token inmediatamente después del clone.
- `sanitizeAnalyzerEnv` mantiene la limpieza de `GITEA_TOKEN`; añadir test que verifique `.git/config`
  sin token y el entorno de analizadores sin token.

## Verificación

- Test de regresión con el fixture malicioso (plugin que escribe un marcador) => el marcador no
  existe.
- Test de `worktree.ts`: clonar un repo de prueba y comprobar que `.git/config` no contiene el token.
- Correr la suite (`pnpm test`) y `pnpm build`.
- Re-scan `~/security-audit/bin/scan-{secrets,sast,deps}.sh` sobre el repo corregido.
