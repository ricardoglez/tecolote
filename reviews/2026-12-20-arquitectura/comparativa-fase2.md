# Comparativa de la fase 2 — refactor propuesto (20-dic-2026)

> Mismo brief (`brief/fase2-brief.md`) + mismos 19 hallazgos consolidados, mismo agente read-only,
> mismo snapshot `236792e`. Reportes completos: `fase2/glm-5.3.md` y `fase2/kimi-k3.1-pro.md`.

## Números

| | glm-5.3 | kimi-k3.1-pro |
|---|---|---|
| Tiempo | **6 min 08 s** | 10 min 40 s |
| Pasos / tool calls | 42 / 73 | 14 / 88 |
| Reporte | 43.3k chars (289 líneas) | 36.5k chars (530 líneas) |
| Tokens in / cache / out / rsn | 82,450 / 2,259,328 / 15,212 / 17,868 | 142,667 / 933,120 / 16,735 / 25,794 |
| Costo estimado | **~$0.85** | ~$0.90 |
| Allowance (0.42% vs 1.5%) | 0.42% | 1.5% |
| Herramientas | read, glob, grep | read, glob, grep |
| Ediciones / errores | 0 / 0 | 0 / 0 |

Allowance Go medido: 72% → 74% (+2 pts por las dos corridas; resetea 21-dic 13:12 CST).

## Qué coinciden (confianza alta)

- **Validación de ARQ-1..5: los dos las confirman** con `archivo:línea`, y los dos matizan que
  `submit_review.approve` fue decisión deliberada de compatibilidad → el fix es **añadir una operación
  segura**, no mutilar `submit_review`. Los dos detectan que ARQ-4 es **espec-consistente** (el spec
  actual dice "sin findings ⇒ looks_good"): cambiarlo es cambio de spec, no bugfix.
- **Diagnóstico de fondo**: el núcleo determinista está bien; el problema es que nada obliga a pasar
  por él. Arquitectura objetivo = **ports & adapters funcional + composition root + pipeline explícito
  de publicación + registry único de tools + contexto por head (singleflight) + política de retry por
  método + result types + hash con semántica explícita + salud del pack**.
- **Compatibilidad**: no se rompe `submit_review.approve`, ni `approve_pr`/`reject_pr`, ni las tools
  inline deprecated, ni la pureza de gate/validate/render, ni el worktree aislado, ni los quirks de
  Gitea 28.4, ni el renderer v1 byte a byte.
- **Ambos rechazan** enterprise-style: sin framework DI, sin repository/UoW genérico, sin event
  sourcing/outbox durable, sin bus/daemon, sin plugins dinámicos.

## Qué difiere

| Tema | glm-5.3 | kimi-k3.1-pro |
|---|---|---|
| Tool de publicación | `publish_review` (input: review + `verify_pack?`; output: status/verdict/event/id) | `publish_validated_review` (no acepta `event`/`commit_id`/`worktree_path`; devuelve `published\|already_published` + idempotency key) |
| Tool de evidencia | `get_head_file` (`content_sha256` + líneas acotadas) | `get_review_evidence` (requests acotados `{path, side, line, end_line}`) + `get_cached_review` |
| ARQ-4 (salud en gate) | **Mantiene 3 veredictos** y la gate pura; `computePackHealth` + **regla de acknowledgment** en `validateReview`: salud roja obliga a ≥1 finding con origen correspondiente o la validación falla. Rechaza el 4.º veredicto `incomplete` (rompe enum, caché, evals y renderer a la vez). | **Añade 4.º veredicto `incomplete`** + matriz de señales (`block` vs `incomplete`: CI failure/error y specs invalid bloquean; CI pending/unavailable, policy inválida, truncado, analyzer degradado → `incomplete`) + sección/sello "Salud de la evidencia" en renderer v2. Exige cambio de spec y de evals. |
| Evidencia (ARQ-3) | `content_sha256` por archivo en el pack + `diagnostic_fingerprint` en findings tool-backed | Pack/Review v2 con `source_hash` + `evidence_hash`; `ChangedFileV2` con hash de head **y** merge-base; `EvidenceV2.side: 'new'\|'old'` (archivos borrados), fingerprint que coincide con tool/rule/path/line, reglas de anclaje path/rango, agrupación inline por `(path, side, line)` |
| ARQ-2 (identidad) | `expectedHeadSha`/`expectedPackHash` también en rama `worktree_path` + fix del eval | **Corrige el remedio de la fase 1**: pasar `expected_head_sha` como argumento sería otra tautología; hay que leer el HEAD real del snapshot o reconstruir desde Gitea, y marcar `worktree_path` como `local_only` / `publishable: false` |
| Hash (ARQ-6) | `pack_hash` v2: **fuera `ci`**, dentro `policy.raw_sha256` (`source_hash` de facto) | Separación explícita **`source_hash`** (head+diff+policy cruda+hashes de contenido) vs **`evidence_hash`** (incluye CI, specs, coverage, analyzers, truncado); `symbols` fuera de ambos |
| Idempotencia | Clave natural `(owner,repo,head_sha,pack_hash,prompt_hash,model_id)` + `force`; outbox-lite no durable | Igual + estados `ready → submitting → submitted \| unknown`, reconciliación por marcador HTML `<!-- tecolote-review:<key> -->`, y **límite honesto**: la carrera recheck↔POST no se elimina sin soporte del servidor |
| Estado a escala | `ReviewContext` singleflight + reuso de worktree en la corrida (mata el clon doble) + enum `ReviewFlowStatus` reportado | Igual + bare-mirror cache por repo, locks por repo, store atómico, semáforos global/por repo, backpressure, LRU, memoización de `(revision,path)` — todo como hipótesis a benchmark |
| Patrones | 11 patrones, cada uno con ARQ que cierra, costo y "cuándo NO"; lista explícita de rechazados | 8 patrones con la misma disciplina; añade **typestate** (TS impide publicar no validado) y 5 patrones descartados |
| Migración | 6 fases (F0 higiene horas → F1 evidencia → F2 publicación → F3 hash → F4 salud → F5 unificación); **primero F0** (horas, cero riesgo) | 7 fases (identidad en validación → publicación vertical slice opt-in → evidencia v2 → salud → unificación → escala/idempotencia durable → higiene); **primero cerrar identidad en validación** |
| OpenSpec | Deltas por spec (review-verdict, review-pack, pr-management, submit-review, review-threads) + 1 change por fase | 5 changes nombrados: `close-review-validation`, `version-review-evidence`, `expose-validated-publication`, `gate-review-health`, `reconcile-review-contracts` |

## Pros y contras

**glm-5.3**
- **Pro**: pragmático y secuenciado para aterrizar: F0 de horas con riesgo cero; su solución a ARQ-4
  (acknowledgment en el validador) **no rompe** el enum de veredictos, ni la cache, ni los evals, ni el
  renderer — cuesta mucho menos que `incomplete`; cada patrón trae "cuándo NO usarlo"; rechaza
  explícitamente el 4.º veredicto con argumentos. Más barato en allowance (0.42% vs 1.5%) y 2× más rápido.
- **Contra**: su remedio para ARQ-2 (pasar `expected_head_sha` a `worktree_path`) es **tautológico** —
  comparar `review.head_sha` contra sí mismo no prueba nada contra el mundo real; no cubre archivos
  borrados (lado `old`); la idempotencia es en-proceso, sin reconciliación de publicación incierta.

**kimi-k3.1-pro**
- **Pro**: más riguroso en contratos y bordes: detecta la tautología del remedio de ARQ-2 y la del eval;
  `side: old|new` para borrados; `evidence_hash` separado; `unknown` + reconciliación con marcador;
  typestate; `local_only` no publicable; honesto sobre lo que no puede garantizarse (carrera con el POST);
  nombres y contenido de changes OpenSpec listos.
- **Contra**: el 4.º veredicto `incomplete` es una **ruptura de contrato grande** (enum cerrado, caché,
  renderer, evals, baseline) que su propio plan mete hasta la fase 4; más caro en allowance; su paso
  inicial (identidad en validación) exige refactor de la ruta antes de ver valor.

## Veredicto

**Se complementan también en la fase 2.** El híbrido natural: secuencia de glm (F0 higiene → F1
identidad/evidencia → F2 publicación) + los detalles de contrato de kimi (side old/new, `local_only`,
eval no tautológico, idempotencia con `unknown` + reconciliación). El único desacuerdo de diseño real
es **ARQ-4**: `incomplete` (kimi) vs acknowledgment en el validador (glm) — es decisión de producto
(cambia veredictos y evals vs no los cambia); pendiente de que Ricardo elija.

## Verificación

Ambos confirman los hallazgos con `archivo:línea`; no hubo ediciones ni comandos de shell (agente
read-only). Muestra de verificación de la fase 1 (7 afirmaciones) se cumple igual para la fase 2: los
dos modelos citan las mismas líneas para ARQ-1..5 que verifiqué a mano.
