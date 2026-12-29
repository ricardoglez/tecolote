## Why

La revisión de arquitectura local del autor (fuera del repo; rama `archivo-redactor`) dejó
abierto **ARQ-1**: la ruta de publicación segura no es alcanzable y la alcanzable no tiene
guardas.

- `publishReview` (`src/review/publish.ts`, gate que nunca aprueba y publica siempre el evento
  calculado) no la llama ninguna tool MCP: sólo existe en tests.
- La única tool que publica es `submit_review`, cuyo enum acepta `approve`
  (`src/types/tools/submit-review.types.ts`) y lo mapea directo a `APPROVED` en el cliente, sin
  pasar por `validateReview` ni por `computeVerdict`. El «never approve» es hoy convención de
  biblioteca, no restricción del sistema.
- F2 dejó la validación v2 **fail-closed**: `validateReview` exige el contexto del pack v2
  (`mergeBase`, `diagnostics`, hashes esperados) y ni `validate_review` ni `publishReview` lo
  pasan, de modo que un `Review` v2 no puede validarse ni publicarse todavía.

Este change es la fase **F3 `expose-validated-publication`** del plan de integración local del autor (fuera del repo): el único
camino de publicación validada (`publish_validated_review`: pack v1/v2 según el `schema_version`
del Review → validate con esa identidad/contexto → gate → render → publish) con idempotencia,
estados explícitos y reconciliación; `submit_review` queda como
primitiva de bajo nivel, documentada como tal.

## What Changes

- **Pipeline de publicación validada** (`src/review/pipeline.ts`, nuevo): `ReviewPipeline.run`
  construye el pack en la versión del Review (v1 o v2), valida con esa identidad y contexto
  (`pack_hash` en v1; `options.v2` en v2), deriva el veredicto de la gate pura, renderiza (con
  `changedFiles` y `evidenceValidations`) y publica el evento de la gate. Re-chequea el head justo
  antes del POST (`stale_head`, cero POST si se movió).
- **Tool `publish_validated_review`** (`src/tools/publish-validated-review.ts`, nuevo; capability
  nueva `review-publication`): entradas `owner`, `repo`, `number`, `review`, opcionales
  `run_checks` y `force`. El input **no** acepta `event`, `commit_id`, `worktree_path` ni
  `publisher`: la identidad del publicador se deriva del token (`GET /user` vía
  `client.getAuthenticatedUser()`). Tools 19 → 20.
- **Cableado v2** (`src/review/validate.ts` ya lo soporta con `options.v2`): el pipeline elige el
  pack según el `schema_version` del Review (v1 para `"1"` con su `pack_hash`, v2 para `"2"`);
  `publishReview` y la tool `validate_review` pasan el contexto v2 (mergeBase, diagnósticos,
  hashes esperados) y `renderReview` recibe `changedFiles`/`evidenceValidations`; las reglas de
  evidencia v2 y la separación `old`/`new` del inline se aplican al publicar.
- **Idempotencia con estados** (`src/review/publication-store.ts`, nuevo): clave derivada
  (`owner`, `repo`, `head_sha`, `source_hash`, `evidence_hash`, hash canónico del Review,
  versión de gate, hash del body renderizado); marcador `<!-- tecolote-review:<key> -->` añadido
  por el publicador (el renderer sigue puro y byte-idéntico en v1); estados
  `ready → submitting → submitted | unknown`; un 5xx/timeout en el POST deja `unknown` **sin
  retry automático**; reconciliación con `GET` de reviews buscando el marcador; `force` salta la
  idempotencia.
- **Caché de reviews con consumidor** (`src/review/cache.ts`): el pipeline consulta la caché con
  la clave `(owner, repo, head_sha, source_hash, prompt_hash, model_id)`: un hit reutiliza la
  review validada aunque `evidence_hash` (CI) haya cambiado; `force` la ignora.
- **Specs y docs**: capability nueva `review-publication`; deltas en `review-verdict`
  (`Publication safety gate`, `Review validation tool`, `Review cache by evidence hash`) y en
  `submit-review` (`submit_review` es primitiva de bajo nivel, no gateada); README EN/ES y
  CHANGELOG.

## Capabilities

### New Capabilities

- `review-publication`: tool `publish_validated_review` (pack v1/v2 según el Review → validate →
  gate → render → publish sin `event`/`commit_id`/`worktree_path`/`publisher` en el input),
  idempotencia con estados, reconciliación por marcador y consumo de la caché de reviews.

### Modified Capabilities

- `review-verdict`: la `Publication safety gate` pasa a estar ligada a
  `publish_validated_review`; `validate_review` valida `Review` v2 contra el pack v2 reconstruido;
  la caché de reviews versiona `source_hash` en v2 (un cambio de CI no la invalida).
- `submit-review`: `submit_review` queda declarada primitiva de bajo nivel (no valida, no corre
  la gate, no deriva el evento); `approve` y los wrappers `approve_pr`/`reject_pr` se conservan.

## Impact

- Código: `src/review/pipeline.ts` (nuevo), `src/review/publication-store.ts` (nuevo),
  `src/review/publish.ts` (contexto v2, marcador), `src/review/validate.ts` (sin cambio de reglas;
  sólo entra por `options.v2`), `src/review/cache.ts` (clave v2), `src/tools/validate-review.ts`
  (contexto v2), `src/tools/publish-validated-review.ts` (nuevo),
  `src/types/tools/publish-validated-review.types.ts` (nuevo), `src/types/review.types.ts`,
  `src/index.ts` (registry 19 → 20), tests por tarea.
- Docs: `README.md`, `README.es.md`, `CHANGELOG.md`, specs vía delta.
- Ruptura: ninguna — tool aditiva; `submit_review` no cambia; un Review v1 sigue validando y
  publicando igual. Un `Review` v2 ahora sí valida y publica, con contexto v2.
- Reversible: sí — retirar `publish_validated_review` no rompe nada; `submit_review` sigue ahí.
- Límite declarado: la carrera entre el recheck de idempotencia y el POST no se elimina sin
  soporte del servidor; se acota con `unknown` + reconciliación y nunca con retry ciego.
