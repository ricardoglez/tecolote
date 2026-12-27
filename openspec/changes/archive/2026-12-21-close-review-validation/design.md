## Context

Fase F1 del plan de integración (`reviews/2026-12-20-arquitectura/PLAN-INTEGRACION.md`, sección
"F1 — close-review-validation"). Cierra ARQ-2 y el eval tautológico. Punto de partida (`archivo-redactor`):
`validateReview` ya acepta `expectedHeadSha` y `expectedPackHash` en sus opciones
(`src/review/validate.ts:402-413`), pero `validateReviewTool` en la ruta remota sólo pasa
`expectedHeadSha: summary.headSha` y en la ruta `worktree_path` no pasa nada; `evals/eval_tools.mjs:137-139`
pasa `expectedHeadSha`/`expectedPackHash` tomados de `review.*`.

## Goals

- Una Review construida contra otro head o contra otro pack **no** valida en la ruta remota.
- La ruta `worktree_path` se identifica como `local_only` y `publishable: false`.
- El harness de evals no puede pasar por identidad comparando el Review consigo mismo.

## Non-Goals

- No se toca `ReviewPack` v2 ni `source_hash`/`evidence_hash` (eso es F2; en F1 se usa el
  `pack_hash` v1 y las opciones `expectedHeadSha`/`expectedPackHash` que ya existían).
- No se cambia el schema del Review ni el renderer ni la gate determinista.
- No se añaden tools (siguen 18).

## Decisions

### D1 — La ruta remota reconstruye el pack para contrastar identidad

`validate_review` sin `worktree_path` construye el `ReviewPack` del head con
`buildReviewPackFromWorktree` (el cuerpo de `buildReviewPack` extraído en `src/review/pack.ts` para
reusar el worktree aislado que ya se abre, sin checkout extra) y pasa
a `validateReview` `expectedHeadSha: summary.headSha` y `expectedPackHash: pack.pack_hash`. Un
Review con `head_sha` o `pack_hash` distintos falla con un tool error que nombra `head_sha` o
`pack_hash` y ambos valores (sin códigos de error nuevos: es el formato de `validateReview`).

- *Alternativa considerada:* confiar en `review.head_sha` cuando el Review no lo declara.
  **Rechazada:** el Review v1 siempre declara `head_sha` y `pack_hash`; la única fuente de verdad
  admisible es el head del PR y el pack reconstruido.
- *Coste:* la ruta remota paga un `buildReviewPackFromWorktree` por llamada (sobre el checkout del
  head que ya se paga).
  Aceptado: la validación sin identidad no vale nada.

### D2 — `worktree_path` ⇒ `assurance: "local_only"`, `publishable: false`

La rama local no puede demostrar identidad (el directorio lo pone quien llama), así que su salida
lleva `assurance: "local_only"` y `publishable: false`, y cualquier `expected_head_sha`/
`expected_pack_hash` recibido en ese modo se ignora con una entrada en `warnings`. La descripción de
la tool lo dice.

- *Alternativa considerada:* rechazar `worktree_path` por completo. **Rechazada:** los tests y el
  harness local la usan para iterar sin red; basta con que no sea publicable.

### D3 — El eval no se alimenta del Review

`evals/eval_tools.mjs` toma `expectedHeadSha` del HEAD real del fixture y `expectedPackHash` del
pack reconstruido (`pack.pack_hash`), y el harness falla si `review.head_sha`/`review.pack_hash`
aparecen como origen de esos valores.

## Risks

- *Riesgo:* evals y tests que llamaban la tool en local verán `publishable:false`. *Mitigación:* los
  tests locales afirman el bloque nuevo; el harness no lo usa como prueba de identidad.
- *Riesgo:* un PR sin `.tecolote.yaml` o sin OpenSpec puede hacer fallar el pack en la
  ruta remota. *Mitigación:* el ensamblado ya tolera ambos (specs `has_openspec: false`, policy
  default) y el error de pack se devuelve como tool error.

## Testing strategy

TDD por tarea: tests en `src/__tests__/tools/validate-review.test.ts` (ruta remota con `getPR` y
worktree mockeados como ya se hace; `deps.buildPack` inyectado con un fake), y en
`evals/` el test del harness.
