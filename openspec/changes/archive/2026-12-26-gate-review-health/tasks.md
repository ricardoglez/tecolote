# Tasks — gate-review-health (F4)

## 1. Implementación

- [x] 1.1 `computePackHealth` pura (ARQ-4, D1/D2)
  - `src/review/pack-health.ts`, `src/types/review-health.types.ts`; test `src/__tests__/review-pack-health.test.ts`.
  - Hechos deterministas del pack: `ci.failure|error` ⇒ `blocking`; `ci.pending|no_checks|unavailable` ⇒ `attention`; `specs.failed` (exit ≠ 0) ⇒ `blocking`; `specs.unavailable` ⇒ `attention`; `policy.invalid` ⇒ `attention`; `analyzers.degraded` (`timed_out|parse_failed|unavailable`) ⇒ `attention`; `limits.truncated` ⇒ `attention`; sin hechos ⇒ `ok`. Sin I/O, sin reloj, orden fijo de `facts`.
  - Orígenes exigidos: `ci.* → ci`, `specs.* → spec`, `policy.* → policy`, `analyzers.* → tool`, `limits.truncated → agent`.
  - Criterio: dos llamadas con el mismo pack devuelven el mismo objeto; cada hecho de la tabla tiene test (presencia, nivel, `required_origin`); el nivel agregado es `blocking` > `attention` > `ok`.

- [x] 1.2 Regla de acknowledgment en `validateReview` (D3/D4/D5)
  - Delta `review-publication` (caché no exime de salud). `src/review/validate.ts`, `src/types/review.types.ts` (`ReviewValidationOptions.pack?: ReviewPack | ReviewPackV2`); `src/review/publish.ts` (preparePublication pasa el pack), `src/review/pipeline.ts` (hit de caché: `computePackHealth(pack actual)` + acknowledgment contra los findings cacheados; si no cumple se descarta el hit), `src/tools/validate-review.ts` (pasa el pack); tests `src/__tests__/review-health-rule.test.ts`, `review-pipeline-cache.test.ts`, `tools/validate-review.test.ts`.
  - Con `options.pack`: `attention` ⇒ al menos un finding del Review con `origin === required_origin` (cualquier severidad); `blocking` ⇒ finding `blocker|important` de ese `origin`. Faltante ⇒ error `health_unacknowledged:<fact_id>` (uno por hecho) y `valid: false`. Sin `pack` no se aplica. `health.relax:<fact_id>` en `policy.rules` relaja sólo hechos `attention`; un `blocking` no se relaja.
  - Criterio: un hit de caché con el pack actual en `ci.failure` y sin finding `origin: ci` NO se publica (cae a validación y devuelve `health_unacknowledged:ci.failure`, sin POST); un hit con el pack sano sigue publicando sin revalidar (`evidence_changed`). `ci.failure` sin acknowledgment ⇒ `health_unacknowledged:ci.failure`; con finding `origin: ci` `blocker|important` ⇒ válida y `changes_required`; `ci.pending` sin acknowledgment ⇒ misma regla y con finding `nit` de `origin: ci` ⇒ válida (el veredicto lo decide la gate); `specs.unavailable` ⇒ acknowledgment, no veto duro; `limits.truncated` ⇒ acknowledgment (`agent`); `policy.invalid` ⇒ `policy`; `analyzers.degraded` ⇒ `tool`; `health.relax:ci.pending` con policy válida ⇒ válida sin finding; `health.relax:ci.failure` se ignora. `computeVerdict` sin cambios (3 veredictos, tests de la gate intactos); renderer v1 byte-idéntico.
  - Cableado: `validate_review` y `publish_validated_review` (pipeline) pasan el pack que ya construyen; las rutas locales con `worktree_path` no aplican la regla y siguen `publishable: false`.

- [x] 1.3 `parse_failed` en analyzers y diagnósticos limitados a archivos conservados (ARQ-12, D6)
  - `src/types/review.types.ts` (`CoverageStatus.ParseFailed`), adaptadores (`eslint`, `knip`, `dependency-cruiser`, `ast-grep`), `src/review/pack.ts` (filtro por `changed_files` tras truncado); tests `src/__tests__/review-analyzers-*.test.ts`, `review-pack.test.ts`.
  - Criterio: stdout malformado o truncado ⇒ `parse_failed` con reason, nunca `ran` con cero diagnósticos (incluye una línea no vacía que no parsea en el stream JSON-lines de `ast-grep`); diagnósticos con `path` fuera de los archivos conservados se descartan; `changed_files.length + limits.omitted.length` = archivos cambiados sin truncar y `coverage` sin cambios; el pack sigue siendo válido; `tsc` queda fuera (texto).

## 2. Evals y cierre

- [x] 2.1 Evals/baseline v4 y documentación del cambio de gate (D7)
  - `evals/` (baseline v4 + informe `evals/eval-v3-*.md` o el nombre que use el harness), `README.md`/`README.es.md` si hay prosa que actualizar.
  - Criterio: set dorado re-corrido con la regla; los packs offline (`ci: unavailable`) exigen acknowledgment y el movimiento de veredicto se documenta como cambio de gate/versión; el caso histórico #39 (`CI pending → looks_good`) re-simulado ya no produce `looks_good` sin acknowledgment.

- [x] 2.2 Archive del change, CHANGELOG y gates de fase
  - `openspec archive gate-review-health`, `CHANGELOG.md` `[Unreleased]`, README EN/ES con lo observable.
  - Criterio: `openspec validate --all --strict` verde, `pnpm typecheck && pnpm test && pnpm build` verdes; delta aplicado.

**Aceptación F4:** ningún pack con hecho `attention|blocking` sin acknowledging valida; `computeVerdict` sigue puro con 3 veredictos; renderer v1 byte-idéntico; caso #39 imposible; analyzer roto nunca equivale a «clean»; `openspec validate gate-review-health --strict` verde.
