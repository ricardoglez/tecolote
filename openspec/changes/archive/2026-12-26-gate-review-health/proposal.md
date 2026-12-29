## Why

La revisión de arquitectura local del autor (fuera del repo) dejó abiertos **ARQ-4** y
**ARQ-12**: el veredicto no mira la salud de lo que rodea a la review y un analyzer roto se
presenta como «limpio».

- **ARQ-4**: la gate (`computeVerdict`) sólo ve los findings del Review. Un CI `failure`/`error`,
  un CI `pending` o `no_checks`, specs no ejecutados, una policy inválida, un analyzer degradado o
  un diff truncado no dejan rastro en el veredicto: un Review sin findings publica `looks_good` en
  silencio. Es el caso histórico #39 (`tasks.md:122`: CI `pending` → `looks_good`).
- **ARQ-12**: la salida JSON malformada o truncada de un analyzer se lee como «ran» con cero
  diagnósticos (`parseEslintOutput` y afines), y tras el truncado quedan diagnósticos de archivos
  que el pack ya no conserva.

Este change es la fase **F4 `gate-review-health`** del plan de integración local del autor (fuera del repo): la salud del pack se
calcula de forma pura y se **exige acknowledgment** en el validador, sin tocar la gate (que sigue
siendo pura, con sus 3 veredictos) ni el renderer v1 (byte-idéntico).

## What Changes

- **`computePackHealth(pack)` puro** (`src/review/pack-health.ts`, `src/types/review-health.types.ts`):
  hechos deterministas del pack (v1 o v2) con nivel `ok | attention | blocking` y el `origin` que
  el Review debe usar para acknowledged cada hecho.
- **Regla de acknowledgment en `validateReview`** (`src/review/validate.ts`): cuando se pasa el
  pack (v1 o v2), todo hecho `attention` exige al menos un finding del Review con el `origin`
  requerido (cualquier severidad) y todo hecho `blocking` exige un finding `blocker` o `important`
  de ese origin. Faltante ⇒ `valid: false` con error `health_unacknowledged:<fact_id>`. El
  cableado de `options.pack` toca `validate_review`, `preparePublication` y el pipeline; antes de
  reusar un hit de caché, el pipeline recalcula la salud del pack actual y verifica el
  acknowledgment contra los findings cacheados (si no cumple, descarta el hit y valida normal).
- **`parse_failed` en coverage** (`CoverageStatus.ParseFailed`): salida JSON malformada o truncada
  de un analyzer ⇒ `parse_failed`, nunca `ran` con cero diagnósticos; los diagnósticos se limitan
  a los archivos conservados después del truncado (ARQ-12).
- **Relajación opt-in por policy**: la regla string `health.relax:<fact_id>` en `policy.rules`
  relaja a informativo un hecho `attention` (p. ej. `ci.pending`); un hecho `blocking` nunca se
  relaja.
- **Evals/baseline v4**: el set dorado se re-corre con la regla y se documenta el movimiento de
  veredicto como cambio de gate/versión, no como regresión del modelo; se demuestra que el caso
  #39 ya no puede pasar.
- **Spec deltas**: `review-verdict` (requisitos nuevos `Pack health signals` y `Pack health
  acknowledgment`, `Review validation tool` ampliado); `review-pack` (`Analyzer adapter coverage`
  con `parse_failed` y requisito nuevo `Diagnostics limited to kept files`); `review-publication`
  (la caché no exime de la salud del pack actual).

## Impact

- Capabilities afectadas: `review-verdict`, `review-pack`, `review-publication`. Sin tools nuevas
  (siguen 20) ni cambios de esquema de entrada/salida de tools.
- Cambio observable: un Review (v1 o v2) sin acknowledgment de un pack con hechos de salud ya no valida;
  los packs offline de los evals (`ci: unavailable`) pasan a exigir acknowledgment.
- Reversible: sí — la regla vive en el validador, no en la gate; `computeVerdict` y el renderer v1
  quedan intactos.

## Non-Goals

- No se añaden veredictos ni se cambia `computeVerdict` (sigue puro, `looks_good` /
  `looks_good_with_notes` / `changes_required`).
- No se toca el renderer v1 (sigue byte-idéntico) ni los veredictos de `computeVerdict`; la
  publicación validada de F3 sí recibe el cableado de `options.pack` y el re-chequeo de salud del
  hit de caché, pero sin cambiar su contrato de estados, idempotencia ni marcador.
- No se hace durable la tienda de publicaciones ni la caché (F6).
- No se inventan checks nuevos en el pack: sólo se exige reconocer lo que el pack ya observa.
