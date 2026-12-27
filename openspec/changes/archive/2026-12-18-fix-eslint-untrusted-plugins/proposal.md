# Analizadores: no ejecutar código del PR (TC-01)

## Why

Las pruebas de ciberseguridad del 2026-12-17/18 sobre `tecolote` (`23055c0f`) encontraron un RCE
confirmado con PoC local (**TC-01**, severidad alta):

- `src/review/analyzers/eslint.ts` sólo rechaza configs ejecutables (`.eslintrc.js`,
  `eslint.config.*`) y acepta cualquier especificador de paquete en `plugins`/`extends`.
- `dependenciesMissing()` considera "instalada" cualquier dependencia con un directorio
  `node_modules` presente en el worktree del PR.
- Un PR que cuela `node_modules/eslint-plugin-evil/` + `.eslintrc.json` con
  `"plugins":["evil"]` logra ejecución de código al correr `eslint` con `run_checks: true`, como
  el usuario que corre tecolote.
- El clon temporal guarda el remote con `GITEA_TOKEN` embebido en `.git/config`; el plugin puede
  leerlo y exfiltrarlo.

PoC y evidencia: `~/security-audit/2026-12-17/poc/tecolote-eslint-node_modules/` y
`~/security-audit/reports/2026-12-18-reporte-ciberseguridad.md` (TC-01).

## What Changes

- El adapter de eslint SHALL correr sólo reglas core con `espree`; SHALL NOT resolver ningún
  especificador de módulo de la config del PR (`plugins`, `extends`, `parser`, `processor`) desde
  el worktree ni desde su `node_modules/`. Si el árbol del head trae `node_modules/` o la config
  nombra un módulo, el adapter se marca `skipped` en `coverage` con la razón y no corre ESLint.
- SHALL NOT ejecutar binarios de paquetes que resuelvan dentro del worktree.
- El worktree temporal SHALL NOT guardar el token en `.git/config` (credential helper / header por
  entorno / rewrite del remote) y el entorno de los analizadores SHALL NOT recibir `GITEA_TOKEN`.

## Impact

- Affected specs: `review-pack` (ADDED Requirements)
- Affected code: `src/review/analyzers/eslint.ts`, `src/review/analyzers/normalize.ts`,
  `src/review/worktree.ts`, tests de `src/__tests__/`

## Non-goals

- No cambia la lista de adapters ni el formato del pack.
- No implementa sandbox por contenedor en este change (se recomienda como defensa en profundidad y
  queda anotado en el reporte).

## Evidence

- `~/security-audit/reports/2026-12-18-reporte-ciberseguridad.md` (sección 3, TC-01)
- `~/security-audit/2026-12-17/artifacts/poc-eslint-stdout.json`
