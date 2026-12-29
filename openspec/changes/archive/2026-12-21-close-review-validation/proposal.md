## Why

La revisión de arquitectura local del autor (fuera del repo; rama `archivo-redactor`) dejó
abierto **ARQ-2**: `validate_review` en la ruta remota contrasta el `head_sha` del Review contra el
head real del PR, pero no contrasta `pack_hash` contra el pack reconstruido para ese head — y el
camino `worktree_path` no lleva ninguna identidad: valida contra el directorio local y su resultado
se ve igual de publicable que el de la ruta remota. Además el harness de evals (`evals/eval_tools.mjs`)
alimenta `expectedHeadSha`/`expectedPackHash` desde el propio `review.*`, así que el eval no puede
fallar por identidad (se compara consigo mismo).

Este change es la fase **F1 `close-review-validation`** del plan de integración local del autor (fuera del repo): que
`validate_review` valide contra el mundo real (head y pack reconstruidos) y que lo local se marque
como no publicable.

## What Changes

- **Ruta remota con identidad real** (`src/tools/validate-review.ts`,
  `src/review/validate.ts`): la ruta remota reconstruye el `ReviewPack` del head (`buildReviewPack`)
  y valida el Review contra el head real (`expectedHeadSha`) **y** contra el `pack_hash` del pack
  reconstruido (`expectedPackHash`); tool errors que nombran `head_sha` o `pack_hash` y
  ambos valores. (ARQ-2)
- **Lo local no es publicable** (`src/tools/validate-review.ts`,
  `src/types/tools/validate-review.types.ts`): la rama `worktree_path` devuelve
  `assurance: "local_only"` y `publishable: false`, ignora `expected_head_sha`/`expected_pack_hash` con
  un `warnings` si vienen y la descripción de la tool lo dice. (ARQ-2)
- **Eval no tautológico** (`evals/eval_tools.mjs`, `evals/test_eval_review.py` si aplica): los
  valores esperados de identidad salen del pack/HEAD reales del fixture, no de `review.*`; el
  harness marca como error usar `review.head_sha`/`review.pack_hash` como fuente de verdad.
- **Delta de spec y README**: `review-verdict` gana los escenarios de identidad y el requisito de
  `local_only`; README (EN/ES) describe qué garantiza cada modo.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `review-verdict`: `validate_review` contrasta head y `pack_hash` contra el pack reconstruido en la
  ruta remota, y marca `worktree_path` como `local_only` / `publishable: false`.

## Impact

- Código: `src/tools/validate-review.ts`, `src/types/tools/validate-review.types.ts`,
  `src/review/validate.ts` (opciones `expectedHeadSha`/`expectedPackHash` que ya existían), tests en `src/__tests__/tools/validate-review.test.ts`; `evals/eval_tools.mjs`.
- Docs: `README.md`, `README.es.md`, `openspec/specs/review-verdict/spec.md` (vía delta).
- No cambia el schema del Review ni del ReviewPack (v1); no se añaden tools (siguen 18).
- Ruptura deliberada y acotada: los resultados de la ruta `worktree_path` ganan dos campos
  (`assurance`, `publishable`), y un Review con `pack_hash` ajeno al head deja de validar.
- Reversible: sí; añade campos y errores, no quita ninguno.
