## 1. Resolver el binario de OpenSpec

- [x] 1.1 Agregar en `src/review/specs.ts` la resolución del binario `openspec` (`TECOLOTE_OPENSPEC_BIN`, directorios globales pnpm/npm existentes) y usarla en `buildSpecsSection`.
  - Verificado: `resolveOpenspecBin(env)` en `src/review/specs.ts` (orden override → `PATH` heredado → dirs pnpm/npm existentes → fallback `openspec`; no ejecuta `node_modules/.bin` del worktree por F-1 de la review 165); `BuildSpecsSectionOptions.env` en `src/types/review.types.ts`; `pnpm typecheck` verde.
- [x] 1.2 Tests en `src/__tests__/review-specs.test.ts`: override explícito, directorio global pnpm/npm fuera del PATH heredado, binario ausente → `unavailable` y regresión de binario local del worktree ignorado.
  - Verificado: 5 tests nuevos; RED de la regresión F-1 `1 failed | 13 passed`; `pnpm vitest run src/__tests__/review-specs.test.ts` → 14/14; `pnpm test` → 48 archivos / 483 tests verdes.
- [x] 1.3 Documentar en README EN/ES el comportamiento de resolución y el override `TECOLOTE_OPENSPEC_BIN`; actualizar el delta del spec `review-pack`.
  - Verificado: `README.md`/`README.es.md` con el párrafo de resolución y la fila `TECOLOTE_OPENSPEC_BIN`; proposal actualizado (ruta absoluta al runner sin tocar PATH del hijo, sin `/usr/local/bin`, F-2 de la review 165); `openspec validate --all --strict` → 9 passed, 0 failed; E2E CLI con `PATH=/usr/bin:/bin` sobre PR #52 → `specs.status: ran`, `validation` 0, `list` 0.
