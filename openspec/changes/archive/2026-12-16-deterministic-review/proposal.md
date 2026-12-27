## Why

Hoy la review de tecolote depende del juicio libre del LLM sobre el diff textual: el `head.sha`
puede ser el mismo y salir otro veredicto o distinto set de hallazgos, porque no hay hechos
canónicos, reglas ejecutables, validación de citas ni caché por evidencia. El watch ya evita
re-revisar el mismo sha, pero la review publicada sigue siendo difícil de reproducir y de auditar.

## What Changes

- **NEW** tool de sólo lectura `get_review_pack(owner, repo, number, head_sha?)` que arma un
  `ReviewPack` JSON canónico y cacheable del head: diff con líneas cambiadas, requirements de
  OpenSpec + `openspec validate`, snapshot de CI, política del repo y cobertura de adaptadores.
- **NEW** tool/validator `validate_review` que valida un `Review` JSON contra el `ReviewPack`
  (esquema, citas por contenido, severidad, gate verdict→event) y permite renderizar Markdown
  determinista.
- **NEW** módulos internos `src/review/{pack,gate,validate,render}.ts` y adaptadores opcionales
  de analizadores (empezando por `tsc` y `ast-grep`); CodeGraph queda como proveedor opcional de
  símbolos/impacto sólo si el spike lo justifica.
- **NEW** configuración versionada por repo `.tecolote.yaml` v1 (límites, política, checks
  opt-in, proveedor de símbolos).
- Sin nuevas dependencias runtime en `tecolote`: los analizadores se invocan como binarios
  externos detrás de adaptadores opcionales. El techo `comment`/`request_changes` y el
  human-in-the-loop no cambian; nunca `approve`.

## Capabilities

### New Capabilities

- `review-pack`: construcción determinista y canónica de la evidencia de un PR (diff, specs,
  CI, policy, adapters opcionales) con hash estable y tool de sólo lectura.
- `review-verdict`: validación de findings y citas contra el head, gate determinista de
  verdict→event, renderer Markdown determinista y caché/reutilización por `pack_hash`.

### Modified Capabilities

- Ninguna.

## Impact

- `src/review/{pack,gate,validate,render}.ts` — **NEW**
- `src/review/analyzers/{types,tsc,ast-grep,knip,dependency-cruiser,eslint,codegraph}.ts` — **NEW**
- `src/tools/get-review-pack.ts`, `src/tools/validate-review.ts` — **NEW**
- `src/types/review.types.ts`, `src/types/tools/{get-review-pack,validate-review}.types.ts` — **NEW**
- `src/client.ts` / `src/index.ts` — reutilizar `getCommitStatus` y registrar 2 tools nuevas
- `src/__tests__/...` — unit + integración con fixtures de repos falsos
- Perfil `revisor-de-codigo`: `scripts/tecolote-watch.py`, skills del revisor, prompt del
  cron `cron-1` (fuera de este repo, documentado en `tasks.md`)
- `README.md`, `README.es.md`, `AGENTS.md` — `.tecolote.yaml` y flujo de evidencia
