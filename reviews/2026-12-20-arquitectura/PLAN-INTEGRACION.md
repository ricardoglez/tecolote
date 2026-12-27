# Plan de integración — refactor de arquitectura de tecolote

> **Para Hermes:** ejecutar con la skill `subagent-driven-development` (o `openspec` por change), tarea por tarea,
> con revisión de cumplimiento y de calidad en cada PR. Cada fase = un change de OpenSpec en
> `openspec/changes/<nombre>/`, un branch `task/<n>-<slug>` y un PR **con base `archivo-redactor`** (nunca `main`).

**Goal:** convertir el pipeline determinista de tecolote (ya existente y puro) en el único camino
alcanzable para publicar una review, con contratos de evidencia cerrados, salud del pack en la
validación, un runtime único MCP/CLI y una superficie MCP tipada y honesta — sin romper lo que ya está bien.

**Architecture:** ports & adapters funcional + composition root + pipeline explícito de publicación
(`pack → validate → render → publish`) + registry único de tools + `ReviewContext` por head
(singleflight) + retry por método + hashes con semántica explícita (`source_hash` / `evidence_hash`) +
salud del pack con **regla de acknowledgment** en el validador (3 veredictos intactos).

**Tech stack:** TypeScript ESM, Node >= 22, pnpm, vitest, `@modelcontextprotocol/sdk` (stdio), zod.
**Snapshot:** `main 236792e` (18-dic-2026). **Rama de integración:** `archivo-redactor` (desde `236792e`;
no se mergea a `main` ni se pushea al espejo GitHub mientras ARQ-1 siga abierto).

**Insumos:**
- `hallazgos-consolidados.md` (ARQ-1..ARQ-19, 10 propuestas priorizadas, qué no romper).
- `fase2/glm-5.3.md` y `fase2/kimi-k3.1-pro.md` (validación de ARQ-1..5 + refactor propuesto).
- `comparativa-fase2.md` (coincidencias, diferencias, pros/cons).

---

## 0. Decisiones de integración

Cada decisión dice qué propuso cada modelo y qué se adopta. Las marcadas **[D]** las confirmó Ricardo.

| # | Tema | glm-5.3 | kimi-k3.1-pro | Se adopta |
|---|---|---|---|---|
| I-1 | **ARQ-4: salud del pack** | `computePackHealth` + **regla de acknowledgment** en `validateReview`; 3 veredictos intactos; rechaza 4.º veredicto | 4.º veredicto `incomplete` + matriz de señales + sección/sello en renderer v2 | **[D] Acknowledgment (glm)**: se mantienen 3 veredictos, la gate pura y el renderer v1; la salud se exige en el validador |
| I-2 | **Evidencia / hashes (ARQ-3, ARQ-6)** | `content_sha256` por archivo + `diagnostic_fingerprint`; `pack_hash` v2 (fuera `ci`, `policy.raw_sha256`) | pack/Review v2 con `source_hash` + `evidence_hash`, hashes de head **y** merge-base, `EvidenceV2.side: 'new'\|'old'`, `policy.source_sha256` | **kimi** (dos hashes explícitos + lado `old` para borrados), con el nombre `head_content_sha256`/`merge_base_content_sha256` y `diagnostic_fingerprint` de ambos |
| I-3 | **Identidad en validación (ARQ-2)** | Pasar `expectedHeadSha`/`expectedPackHash` también en la rama `worktree_path` | Eso es tautológico; hay que leer HEAD/pack reales y marcar `worktree_path` como `local_only` (`publishable: false`) | **kimi**: ruta remota contrasta contra head y pack reconstruidos; `worktree_path` queda local, no publicable; eval deja de compararse consigo mismo |
| I-4 | **Tools nuevas** | `publish_review`, `get_head_file` | `publish_validated_review`, `get_review_evidence`, `get_cached_review` | **kimi**: `publish_validated_review` (no acepta `event`/`commit_id`/`worktree_path`), `get_review_evidence` (sustituye a `get_head_file`, cubre `new`/`old`); `get_cached_review` diferido a F6 (opcional) |
| I-5 | **Idempotencia de publicación** | Clave natural `(owner,repo,head_sha,pack_hash,prompt_hash,model_id)` + `force` | Clave derivada + estados `ready→submitting→submitted\|unknown` + reconciliación por marcador HTML `<!-- tecolote-review:<key> -->` | **kimi** (estados + reconciliación), tienda en proceso en F3 y durable en F6; se admite el límite: la carrera recheck↔POST no se elimina sin soporte del servidor |
| I-6 | **Retry** | GET: 429+5xx; POST/PATCH: sólo 429 con `Retry-After` | Igual | **ambos** (sin desacuerdo) |
| I-7 | **Secuencia** | F0 higiene primero (horas, riesgo cero) | Identidad en validación primero | **híbrido**: F0 higiene → F1 identidad → F2 evidencia → F3 publicación → F4 salud → F5 unificación → F6 escala |
| I-8 | **`submit_review.approve`** | Se mantiene; se añade operación segura | Igual | **ambos** (decisión de producto archivada, `submit-review/spec.md:84-98`) |
| I-9 | **Estilo** | Prohibido DI framework, repository/UoW, outbox, plugins dinámicos, bus/daemon | Igual + descarta incrustar archivos completos en el pack y big-bang | **ambos** |

**Fuera de alcance (YAGNI):** frameworks de DI, repository/unit-of-work genérico, outbox/event sourcing,
plugins dinámicos, corpus completo de archivos dentro del pack, partial clone/`--depth` (toca
`merge-base`; sólo tras benchmark), HTTP/SSE, Python, nuevas dependencias.

---

## 1. Arquitectura objetivo

```
┌───────────────────── COMPOSITION ROOT (único) ────────────────────────┐
│ src/index.ts (MCP stdio)                  src/cli/review-pack.ts       │
│ env GITEA_* → Client → ports → servicios  mismo servicio               │
│ ÚNICO registry de tools                    misma resolución de env     │
└───────────────┬────────────────────────────────────┬──────────────────┘
                ▼                                    ▼
┌──────────── SUPERFICIE (adapters finos) ──────────────────────────────┐
│ src/tools/*.ts (18 hoy + get_review_evidence + publish_validated_review)│
│ dependen de PORTS; nunca de process.env; nunca orquestan               │
└───────────────┬───────────────────────────────────────────────────────┘
                ▼
┌──────────── CASOS DE USO / ORQUESTACIÓN (nuevo, delgado) ─────────────┐
│ ReviewPackService  · ReviewPipeline (validate→render→publish)          │
│ ReviewContext      · por (owner,repo,head_sha): singleflight,          │
│                      worktree reutilizable, caché (cache.ts vivo)      │
└──────┬──────────────────────────────────┬─────────────────────────────┘
       ▼                                  ▼
┌──── ADAPTERS I/O ────────────┐  ┌──── NÚCLEO PURO (sin I/O/env/reloj) ─┐
│ client.ts (retry por método) │  │ gate.ts · validate.ts · render.ts     │
│ worktree.ts · ci.ts · specs  │  │ canonical.ts · pack.ts (assemble)     │
│ symbols.ts · analyzers/*     │  │ + NUEVO: pack-health.ts               │
│ yaml-lite.ts (NUEVO, único)  │  │   · computeSourceHash                 │
└──────────────────────────────┘  │   · computeEvidenceHash               │
                                  └───────────────────────────────────────┘
```

**Dueños de responsabilidad (hoy → objetivo):**

| Responsabilidad | Hoy | Objetivo |
|---|---|---|
| Resolver env/credenciales | regado (`get-review-pack.ts:72`, `validate-review.ts:105,109`) | composition root |
| Orquestar pack | duplicada MCP/CLI (ARQ-15) | `ReviewPackService` |
| Publicar review | inalcanzable desde MCP (ARQ-1) | `ReviewPipeline` → `publishReview` vía `publish_validated_review` |
| Identidad head/pack | opcional y no pasado (ARQ-2) | `validateReview` con `expectedHeadSha`/`expectedSourceHash`/`expectedEvidenceHash` en ruta remota |
| Salud del pack → señal | nadie (ARQ-4) | `computePackHealth` (pura) + acknowledgment en `validateReview` |
| Estado por head / dedup | fuera del repo (ARQ-13) | `ReviewContext` + `PublicationStore` |
| Superficie MCP | doble registro (ARQ-16) | registry único |

**Regla dura de pureza:** ninguna pieza nueva con I/O, `process.env` ni reloj entra a `gate.ts`,
`validate.ts` (reglas de datos), `render.ts`, `canonical.ts`, `pack.ts` (assemble), `pack-health.ts`.

---

## 2. Mapa ARQ → fase → change

| ARQ | Hallazgo (resumen) | Fase | Change |
|---|---|---|---|
| ARQ-1 | `publishReview` inalcanzable; `submit_review` acepta `approve` sin gate | F3 | `expose-validated-publication` |
| ARQ-2 | `validate_review` con `worktree_path` no liga head; eval tautológico | F0/F1 | `close-review-validation` |
| ARQ-3 | `ReviewPack→Review` no cierra (sin contenido/hash, worktree borrado) | F2 | `version-review-evidence` |
| ARQ-4 | gate ignora CI/specs/cobertura/truncado | F4 | `gate-review-health` |
| ARQ-5 | `inline_*` devuelven review id como comment id | F0 | `reconcile-review-contracts` |
| ARQ-6 | `pack_hash` incluye CI (volátil) y colapsa policies inválidas | F2 | `version-review-evidence` |
| ARQ-7 | evidencia no ligada al finding; inline "non-overlapping" drift | F2 | `version-review-evidence` |
| ARQ-8 | retry genérico sobre mutaciones | F5 | `unify-review-runtime` |
| ARQ-9 | rutas de error que se saltan `ok/asToolError` | F0 | `reconcile-review-contracts` |
| ARQ-10 | `list_review_comments` N+1 sin paginar ni tope | F0 | `reconcile-review-contracts` |
| ARQ-11 | dos parsers YAML a mano (~700 líneas) | F5 | `unify-review-runtime` |
| ARQ-12 | JSON inválido de analyzer = "cero diagnósticos" | F4 | `gate-review-health` |
| ARQ-13 | estado/watch/dedup fuera del ejecutable | F5/F6 | `unify-review-runtime` / `scale-review-runtime` |
| ARQ-14 | contratos de salida MCP sin tipo y specs que divergen | F0 | `reconcile-review-contracts` |
| ARQ-15 | MCP y CLI duplican orquestación y divergen en config | F5 | `unify-review-runtime` |
| ARQ-16 | doble registro de tools | F0 | `reconcile-review-contracts` |
| ARQ-17 | cursor decodificado dos veces | F0 | `reconcile-review-contracts` |
| ARQ-18 | campos muertos del pack (`generated_at`, `worktree_path`) | F0 | `reconcile-review-contracts` |
| ARQ-19 | hotspots + tipos inline contra la regla del repo | F0/F5 | `reconcile-review-contracts` / `unify-review-runtime` |

---

## 3. Fases y changes de OpenSpec

Convenciones para todas las fases (de `openspec/config.yaml` y `AGENTS.md`):
- Un change por fase: `openspec/changes/<nombre>/{proposal.md,design.md,tasks.md,specs/<capability>/spec.md}`.
- Cada requisito con al menos un escenario de error, encabezados `####`; cada decisión de diseño con
  alternativa descartada.
- TDD: un ciclo RED→GREEN→REFACTOR por comportamiento; **nunca** escribir implementación antes del test
  que falla; verificar que el test falla (RED) antes de tocar `src/`.
- Tipos siempre en `*.types.ts`; una función por tool; `ok()`/`asToolError()`; sin clases salvo errores
  tipados; sin DI.
- Comandos: `pnpm test -- <ruta> -t "<nombre>"` (vitest), `pnpm typecheck`, `pnpm test`, `pnpm build`,
  `openspec validate <change> --strict`, `openspec validate --all --strict`.
- Branch por change: `task/<n>-<slug>` → PR **base `archivo-redactor`** (Gitea API, body del template
  `.gitea/PULL_REQUEST_TEMPLATE.md`) → pasa por la gate de tecolote (review publicada) → merge del humano.
- **DoD de fase**: todas las tareas marcadas, `pnpm typecheck && pnpm test && pnpm build` verdes,
  `openspec validate <change> --strict` verde, PR con CI verde y review de tecolote publicada.

---

### F0 — `reconcile-review-contracts` (higiene y bordes; horas; cero cambio observable salvo errores)

**Objetivo:** cerrar los bordes baratos (ARQ-5, 9, 10, 14, 16, 17, 18, 19) antes de tocar diseño.
**Spec deltas:** `pr-management` (ids inline honestos, estados `APPROVED`/`REQUEST_CHANGES`),
`submit-review` (payload tipado; wrapper `{state}`), `review-threads` (paginación declarada),
`review-pack` (campos muertos fuera), docs (`docs/evals.xml` 9→18 tools, `README.md:354`).
**Reversible:** sí, todo local.
**Riesgo:** bajo; único cambio observable: campo `id` de `inline_comment`/`inline_suggestion` y conteo de tools en tests.

#### T0.1 — Registry único de tools + catch-all del handler (ARQ-16, ARQ-9)
- **Archivos:** `src/index.ts:153-283,327`; crear `src/types/tool-registry.types.ts`; test `src/__tests__/index.test.ts`.
- **RED:** en `index.test.ts`, (a) un handler que lanza `new Error('boom')` produce `{ isError: true, content:[{ text: /boom/ }] }` en vez de promesa rechazada; (b) cada `name` de `toolRegistrations` tiene exactamente una entrada en el schema map (hoy hay dos estructuras: `toolRegistrations` y `inputSchemasByName`).
  Correr: `pnpm test -- src/__tests__/index.test.ts -t "handler"` → **FAIL**.
- **GREEN:** `ToolDefinition<TArgs,TPayload> = { name; description; inputSchema: ZodType<TArgs>; inputJsonSchema: unknown; outputSchema: ZodType<TPayload>; handler }`; un solo arreglo; el adaptador MCP envuelve el handler en `try/catch → asToolError`; se elimina `inputSchemasByName`.
- **Verificar:** `pnpm typecheck && pnpm test && pnpm build`; `src/__tests__/index.test.ts` y `integration.test.ts` siguen pineando 18 tools.
- **Commit:** `refactor(index): registry único de tools con catch-all del handler`

#### T0.2 — `validate_review`: `extractPrSummary` dentro del try + `prNumber` a `withWorktree` (ARQ-2 parcial, ARQ-9)
- **Archivos:** `src/tools/validate-review.ts:90-116`; test `src/__tests__/tools/validate-review.test.ts`.
- **RED:** con `getPR` devolviendo un PR sin `head.sha`/`base.sha`, la tool responde error de tool (no promesa rechazada); y `withWorktree` recibe `prNumber` (espía).
- **GREEN:** mover `extractPrSummary(pr)` dentro del `try`; añadir `prNumber: number` a las opciones de `withWorktree` en la rama automática.
- **Verificar:** suite + typecheck; commit `fix(validate-review): errores de PR summary como tool error y prNumber en withWorktree`.

#### T0.3 — `list_review_comments`: paginar `/reviews` y acotar el fan-out (ARQ-10)
- **Archivos:** `src/client.ts:235-245`; `src/tools/list-review-comments.ts`; tests `src/__tests__/client.test.ts` y `src/__tests__/tools/list-review-comments.test.ts`; `src/pagination.ts` (reusar cursor opaco).
- **RED:** con dos páginas de `/reviews` (mock fetch) la tool devuelve comentarios de ambas; el fan-out por review nunca excede `MAX_PARALLEL=4` (contador en el mock); `page` nunca aparece en la salida.
- **GREEN:** `getReviews(owner,repo,number,{cursor})` paginado con `MAX_PAGE`; helper `mapWithConcurrency(items, 4, fn)`; cursor opaco.
- **Verificar:** suite; commit `fix(reviews): pagina /reviews y acota el fan-out de comentarios`.

#### T0.4 — Campos muertos fuera y tipos inline a `*.types.ts` (ARQ-18, ARQ-19)
- **Archivos:** `src/types/review.types.ts:304-307`; `src/review/pack.ts:93-95,121-128,234-253`; `src/cli/review-pack.ts:23-31`; `src/review/symbols.ts:49-57`; crear `src/types/cli.types.ts` y `src/types/review-internals.types.ts` (o los `*.types.ts` que el change decida).
- **RED:** test que afirma que el pack construido no tiene las claves `generated_at` ni `worktree_path`; `pnpm typecheck` falla al quitar los campos si algo los lee.
- **GREEN:** borrar campos muertos; mover `CliFlags`, `SymbolsSectionContext`, `CanonicalPackPayload` a tipos externos (sin inline).
- **Verificar:** `pnpm typecheck && pnpm test`; commit `refactor(types): campos muertos fuera y tipos inline extraídos`.

#### T0.5 — Payload tipado de `submit_review` + docs al día (ARQ-14 parcial)
- **Archivos:** `src/types/tools/submit-review.types.ts:53-59`; `src/tools/submit-review.ts:43-54`; `docs/evals.xml:4,10,22`; `README.md:354`; `src/__tests__/tools/submit-review.test.ts`.
- **RED:** test que exige el tipo real de salida (`{id, state, html_url}`) y que `submit_review` en el reporte de tools cuenta 18; `docs/evals.xml` lista 18 tools.
- **GREEN:** `SubmitReviewResult` tipado con el payload real; `docs/evals.xml` con 18; README explicando que `submit_review` es primitiva de bajo nivel (no menciona validación).
- **Verificar:** suite; commit `docs(submit-review): salida tipada y docs honestos (18 tools)`.

#### T0.6 — Ids honestos en `inline_comment` / `inline_suggestion` (ARQ-5)
- **Archivos:** `src/client.ts:423-439`; `src/tools/inline-comment.ts`; `src/tools/inline-suggestion.ts`; `src/types/tools/*`; `openspec/specs/pr-management/spec.md:88-114`.
- **RED:** la salida de `inline_comment` contiene `review_id` (el id de la review devuelta por `submitReview`) y `comment_id` que sólo se llena si la relectura de `GET /pulls/{n}/reviews/{id}/comments` encuentra coincidencia única; si no, `comment_id: null` + warning, y **no** hay segundo POST (assert del mock).
- **GREEN:** `Client.inlineComment` devuelve `{ review_id, comment_id: number|null, warning? }`; `id` se conserva como alias deprecated de `review_id`; adapter relee comentarios una vez, sin retry.
- **Verificar:** suite; delta de spec; commit `fix(tools): inline_comment/inline_suggestion devuelven review_id y comment_id reales`.

**Aceptación F0:** `openspec validate reconcile-review-contracts --strict` verde; `pnpm typecheck/test/build` verdes; 18 tools; nada del flujo de revisión determinista cambia de salida salvo `inline_*`.

---

### F1 — `close-review-validation` (ARQ-2 y eval tautológico)

**Objetivo:** que `validate_review` valide contra el mundo real y no contra lo que el propio Review declara; lo local se marca no publicable.
**Spec deltas:** `review-verdict/spec.md` (`Review validation tool`: `expectedHeadSha`/`expectedSourceHash` en ruta remota; `assurance: local_only`, `publishable: false` en `worktree_path`; scenario de head movido).
**Reversible:** sí; añade campos y errores, no cambia schema de Review.
**Riesgo:** medio — evals y tests que llamaban la tool en local verán `publishable:false`.

#### T1.1 — Ruta remota contrasta head y hashes reconstruidos
- **Archivos:** `src/tools/validate-review.ts:90-140`; `src/types/tools/validate-review.types.ts:11-30`; `src/__tests__/tools/validate-review.test.ts`.
- **RED:** (a) PR con head `B` y Review con `head_sha: A` → error `head_sha_mismatch` con ambos valores; (b) pack reconstruido con `source_hash`/`evidence_hash` distintos a los del Review → error `source_hash_mismatch` (sólo si el Review los declara o si `verify_pack: true`); (c) el test actual del eval tautológico deja de pasar (`review.head_sha` ya no es la fuente de verdad).
- **GREEN:** en la ruta remota: `buildReviewPack` → `validateReview({headDir: ctx.path, expectedHeadSha: summary.headSha, expectedSourceHash: pack.source_hash, expectedEvidenceHash: pack.evidence_hash, ...})`; extender `ReviewValidationOptions` con `expectedSourceHash`/`expectedEvidenceHash` (alias legacy `expectedPackHash` admitido); mapear errores a `asToolError`.
- **Verificar:** suite; commit `feat(validate-review): identidad real de head y hashes en la ruta remota`.

#### T1.2 — `worktree_path` ⇒ `local_only`, `publishable: false`
- **Archivos:** `src/tools/validate-review.ts:76-90`; `src/types/tools/validate-review.types.ts`; test.
- **RED:** llamada con `worktree_path` devuelve `{..., assurance: 'local_only', publishable: false}` y nunca acepta `verify_pack` como prueba de identidad.
- **GREEN:** añadir el bloque de salida; el esquema no admite `expectedHeadSha` en modo local (se ignora con advertencia si viene) y la doc de la tool lo dice.
- **Verificar:** suite; commit `feat(validate-review): marca local_only/publishable:false en worktree_path`.

#### T1.3 — Corregir el eval tautológico
- **Archivos:** `evals/eval_tools.mjs:137-139`; `evals/eval-review.py` (si aplica); `evals/test_eval_review.py`.
- **RED:** test/revisión que falle si `expectedHeadSha`/`expectedPackHash` provienen de `review.*` (hoy `expectedHeadSha: review.head_sha`).
- **GREEN:** derivar de `pack.head_sha`/`pack.source_hash` y del HEAD real del fixture; añadir una comprobación en el harness que marque el uso de `review.*` como error.
- **Verificar:** correr `node evals/eval_tools.mjs --self-check` (o el comando que documente el harness) y `pnpm test`; commit `fix(evals): expected head/hash desde el pack real, no del Review`.

#### T1.4 — Delta de spec y README
- **Archivos:** `openspec/changes/close-review-validation/specs/review-verdict/spec.md`; `README.md` sección de validación.
- **RED/GREEN:** el spec nuevo incluye escenarios de error: head movido, hash distinto, `worktree_path` local.
- **Verificar:** `openspec validate close-review-validation --strict`.

**Aceptación F1:** una Review construida contra otro head/pack **no** valida; `worktree_path` devuelve `publishable:false`; el eval deja de poder pasar contra sí mismo; suite y `openspec validate --all --strict` verdes.

---

### F2 — `version-review-evidence` (ARQ-3, ARQ-6, ARQ-7)

**Objetivo:** que la evidencia cierre: hashes explícitos (dos, no uno), contenido por archivo, lado `old` para borrados, fingerprint de diagnóstico y reglas estrictas de evidencia + inline agrupado.
**Spec deltas:** `review-pack/spec.md` (pack v2: `source_hash`, `evidence_hash`, `head_content_sha256`/`merge_base_content_sha256`, `policy.source_sha256`, `pack_version: v1|v2`); nueva capability `review-evidence/spec.md` (query acotada, lado old/new, fingerprints); `review-verdict/spec.md` (reglas de evidencia v2; Review v2 sin `verdict` declarado).
**Reversible:** parcial — v2 opt-in por `pack_version` (default v1 hasta F3); v1 queda congelado.
**Riesgo:** medio-alto — reglas nuevas pueden invalidar reviews existentes (por eso v2).

#### T2.1 — Tipos v2 en `review.types.ts`
- **Archivos:** `src/types/review.types.ts` (junto a los v1, sin borrar); test `src/__tests__/review-types.test.ts`.
- **RED:** tests de tipos (`expectTypeOf` o compilación) de: `PackVersion.V1|V2`, `ReviewSchemaVersion.V2`, `ReviewPackV2 extends Omit<ReviewPackPayload,'pack_version'> { pack_version: PackVersion.V2; source_hash: string; evidence_hash: string }`, `ChangedFileV2 { head_content_sha256: string|null; merge_base_content_sha256: string|null }`, `ReviewPolicyV2 { source_sha256: string|null }`, `EvidenceV2 { side: 'new'|'old' }`, `FindingV2 { diagnostic_fingerprint?: string }`, `ReviewV2` (sin `verdict`).
- **GREEN:** declarar los tipos (nombres finales en el change; el `Header`/esquema v1 intacto).
- **Verificar:** `pnpm typecheck && pnpm test`; commit `feat(types): contratos v2 de pack, Review y evidencia`.

#### T2.2 — `computeSourceHash` / `computeEvidenceHash` (ARQ-6)
- **Archivos:** `src/review/pack.ts:101-128,210-254`; nuevo `src/review/hash.ts`; test `src/__tests__/review-pack.test.ts`.
- **RED:** (a) dos packs con distinto `ci.state` (`pending`→`success`) ⇒ **mismo** `source_hash`, **distinto** `evidence_hash`; (b) dos policies inválidas distintas ⇒ distinto `source_hash` (por `policy.source_sha256`); (c) `symbols` no entra en ninguno; (d) `evidence_hash` cambia si cambia coverage/truncado/analyzers.
- **GREEN:** partir el hash actual: `source_hash = hash(canonical({version,repo,base_sha,head_sha,merge_base,changed_files,specs,policy(+source_sha256),limits}))`; `evidence_hash = hash(canonical({source_hash, ci, specs.validation, coverage, diagnostics, analyzers, truncated}))`; `assembleReviewPack` produce `pack_version: v2` cuando se pide v2.
- **Verificar:** goldens de hash nuevos (fixture) + suite; commit `feat(pack): source_hash y evidence_hash con semántica explícita`.

#### T2.3 — Hashes de contenido por archivo y `policy.source_sha256`
- **Archivos:** `src/review/pack.ts` (diff/changed files), `src/review/policy.ts` (lectura del YAML crudo), test `src/__tests__/review-pack.test.ts`, `src/__tests__/review-policy.test.ts`.
- **RED:** para un fixture con 1 archivo modificado y 1 borrado: `head_content_sha256` = `git hash-object` del blob en head; `merge_base_content_sha256` = hash del blob en merge-base; `policy.source_sha256` = SHA-256 del `.tecolote.yaml` crudo (null si no hay archivo).
- **GREEN:** calcular los hashes en el worktree (sin traer archivos completos al pack); `readPolicy` guarda el crudo.
- **Verificar:** suite; commit `feat(pack): hashes de contenido por archivo (head y merge-base) y hash de policy cruda`.

#### T2.4 — Tool `get_review_evidence` (read-only, acotada)
- **Archivos:** nuevos `src/tools/get-review-evidence.ts`, `src/types/tools/get-review-evidence.types.ts`; registro en el registry; tests `src/__tests__/tools/get-review-evidence.test.ts`.
- **RED:** (a) `requests: [{path:'src/a.ts', side:'new', line:10, end_line:12}]` devuelve `quote`, `content_sha256` y la identidad (`head_sha`, `source_hash`) del snapshot; (b) `side:'old'` de un archivo borrado responde contra merge-base; (c) `path` con `..`/absoluto → error; (d) > 50 requests o rango > 400 líneas → error de validación; (e) `head_sha`/`source_hash` que no coinciden con el pack reconstruido → error; (f) nunca devuelve archivos ilimitados.
- **GREEN:** handler sobre el snapshot del head (reusar `withWorktree` y `resolveWithin` de `validate.ts:150-163`); output_types en `*.types.ts`; count de tools 18→19 en `index.test.ts`/`integration.test.ts` (actualización deliberada).
- **Verificar:** suite; commit `feat(tools): get_review_evidence con requests acotados y lado old/new`.

#### T2.5 — Reglas de evidencia v2 en `validateReview` (ARQ-7)
- **Archivos:** `src/review/validate.ts:194-209,274-293,314-371`; test `src/__tests__/review-validate.test.ts`.
- **RED (una prueba por regla):** (1) `important` sin evidencia válida baja a `nit` (nunca se publica inline); (2) `blocker`/`important` con `origin: tool|policy` exigen `diagnostic_fingerprint` que coincida con un diagnóstico del pack (tool+rule+path+line) → si no, `invalid`; (3) al menos una evidencia ancla el `path` y el rango principal del finding; (4) evidencia `side:'old'` se verifica contra `merge_base_content_sha256`; (5) finding fuera del diff no genera inline.
- **GREEN:** implementar las reglas sobre el tipo v2; v1 sin cambios.
- **Verificar:** suite + goldens; commit `feat(validate): reglas de evidencia v2 (anclaje, fingerprint, lado old)`.

#### T2.6 — Inline agrupado por `(path, side, line)` (README "non-overlapping")
- **Archivos:** `src/review/render.ts:182-188`; test `src/__tests__/review-render.test.ts`.
- **RED:** dos findings `blocker` en la misma `(path,line)` producen **un** inline comment con ambos cuerpos en orden canónico; lado `old` no colisiona con `new`.
- **GREEN:** agrupar en `renderReview` (v2; v1 intacto byte a byte); actualizar README si hace falta.
- **Verificar:** suite + test de render v1 byte-idéntico; commit `feat(render): inline comments agrupados por (path, side, line)`.

**Aceptación F2:** golden de `source_hash`/`evidence_hash` estable; `pending→success` mueve sólo `evidence_hash`; un cliente sólo-MCP puede producir evidencia completa (incluido borrado); las 5 reglas de evidencia tienen test; v1 sigue validando igual.

---

### F3 — `expose-validated-publication` (ARQ-1 + idempotencia)

**Objetivo:** que publicar pase **siempre** por `validate → render → publish`, con idempotencia y estados explícitos; `submit_review` queda documentada como primitiva.
**Spec deltas:** nueva capability `review-publication/spec.md` (comando, estados, stale head, idempotencia, `unknown`); `review-verdict/spec.md` (`Publication safety gate` ligado a la tool nueva); `submit-review/spec.md` (low-level, no gated; `approve` se conserva).
**Reversible:** sí — tool aditiva; retirarla no rompe nada.
**Riesgo:** medio — superficie nueva (llamadas mal usadas por el cliente LLM); mitigado con descripciones y con `submit_review` etiquetada.

#### T3.1 — `publish_validated_review`: el único camino de publicación
- **Archivos:** nuevos `src/review/pipeline.ts` (o `publish-validated.ts`), `src/tools/publish-validated-review.ts`, `src/types/tools/publish-validated-review.types.ts`; registro; tests `src/__tests__/review-pipeline.test.ts`, `src/__tests__/tools/publish-validated-review.test.ts`.
- **RED:** (a) review inválida ⇒ `submitReview` **no** se llama (mock) y error de validación; (b) el input **no** tiene `event`/`commit_id`/`worktree_path` (schema rechaza campos extra); (c) evento publicado = evento de la gate (nunca `approve`); (d) head movido entre validar y publicar ⇒ `stale_head`, cero POST; (e) `review.valid === false` o `verdict === null` ⇒ cero POST.
- **GREEN:** `ReviewPipeline.run({owner,repo,number,review,run_checks,publisher,force})`: rebuild pack (v2) → `validateReview` con `expected*` → gate → `renderReview` → `publishReview` → salida `{status, review_id?, state?, event, verdict, idempotency_key, source_hash, evidence_hash, reasons}`; registrar con count 19→20 en `index.test.ts`/`integration.test.ts`.
- **Verificar:** suite; commit `feat(review): pipeline de publicación validada y tool publish_validated_review`.

#### T3.2 — Idempotencia con estados y reconciliación
- **Archivos:** nuevo `src/review/publication-store.ts` (+ tipos); `src/types/review.types.ts`; tests.
- **RED:** (a) misma clave (repo+PR+head+hashes+hash(Review)+gate_version+hash(render)) publicada dos veces ⇒ `already_published` sin POST; (b) el body incluye `<!-- tecolote-review:<key> -->`; (c) 5xx/timeout durante el POST ⇒ estado `unknown`, **sin retry automático**; (d) reconciliación: `GET` reviews del PR busca el marcador → encontrado ⇒ `submitted`; ausencia confirmada ⇒ `ready`.
- **GREEN:** `PublicationStore` en memoria con `get/begin/complete/markUnknown`; `reconcilePublication` en el pipeline antes de reintentar; `force` salta la idempotencia (documentado).
- **Verificar:** suite; commit `feat(review): idempotencia de publicación con estado unknown y reconciliación`.

#### T3.3 — Consumo real de la caché de reviews (ARQ-13 parcial)
- **Archivos:** `src/review/cache.ts:30-60`; `src/review/pipeline.ts`; test `src/__tests__/review-cache.test.ts`.
- **RED:** pipeline con mismo `(owner,repo,head_sha,source_hash,prompt_hash,model_id)` y distinto CI reutiliza la review validada anterior (no revalida ni reconstruye el LLM-side); `force` la ignora.
- **GREEN:** `ReviewContext` mínimo: inyecta `createReviewCache` y la consulta como store; la clave natural de `cache.ts:11-19` pasa a tener consumidor productivo.
- **Verificar:** suite; commit `feat(review): la caché de reviews tiene consumidor en el pipeline`.

#### T3.4 — `publish_validated_review` en shadow/opt-in + tests de superficie
- **Archivos:** `src/index.ts` (registro), tests de conteo; `README.md`/`README.es.md` sección de publicación.
- **RED:** el conteo de tools es 20; la descripción de la tool dice "validates and publishes; never approves"; la de `submit_review` dice "low-level; does not run the deterministic review gate".
- **GREEN:** registrar la tool; opt-in por env `TECOLOTE_PUBLISH_VALIDATED=1` si se quiere shadow (por defecto activa si el cambio lo decide); actualizar docs.
- **Verificar:** suite; commit `docs(review): publish_validated_review en la superficie y submit_review etiquetada low-level`.

#### T3.5 — E2E en repositorio scratch
- **Archivos:** `src/__tests__/integration.test.ts` (o `evals/`), script de scratch.
- **RED/GREEN:** abrir un PR scratch, `get_review_pack` → `validate_review` → `publish_validated_review` publica una review con el body del renderer byte a byte; repetir ⇒ `already_published`; `submit_review` sigue funcionando como antes.
- **Verificar:** `pnpm test`; commit `test(e2e): publicación validada extremo a extremo`.

**Aceptación F3:** no existe camino de publicación por la tool nueva que acepte `approve`, evento arbitrario o review no validada; mismo head+evidencia+review ⇒ una sola review publicada; `unknown` reconciliable; `submit_review` intacta; `openspec validate expose-validated-publication --strict` verde.

---

### F4 — `gate-review-health` (ARQ-4 con acknowledgment **[D]** + ARQ-12)

**Objetivo:** que un CI fallido/pending, specs no ejecutados, policy inválida, analyzer degradado o diff truncado **no puedan producir `looks_good` en silencio**, manteniendo 3 veredictos, la gate pura y el renderer v1.
**Spec deltas:** `review-verdict/spec.md` (requisito `Pack health acknowledgment` + tabla de señales y orígenes exigidos); `review-pack/spec.md` (`parse_failed` en coverage, diagnostics filtrados a archivos conservados, truncado visible).
**Reversible:** sí — la regla vive en el validador, no en la gate; relajable por policy.
**Riesgo:** medio — cambia lo que valida (evals/baseline se mueven); el caso histórico `openspec ENOENT` no debe volverse veto duro.

#### T4.1 — `computePackHealth` (pura)
- **Archivos:** nuevo `src/review/pack-health.ts`, `src/types/review-health.types.ts`; test `src/__tests__/review-pack-health.test.ts`.
- **RED:** para cada hecho: `ci.failure|error` ⇒ `blocking`; `ci.pending|no_checks|unavailable` ⇒ `attention`; `specs.failed (exit_code != 0)` ⇒ `blocking`; `specs.unavailable` ⇒ `attention`; `policy.invalid` ⇒ `attention`; `analyzers_degraded` (`timed_out|parse_failed|unavailable`) ⇒ `attention`; `limits.truncated` ⇒ `attention`; sin hechos ⇒ `ok`. Sin I/O, sin reloj, determinista (dos llamadas mismo pack ⇒ mismo objeto).
- **GREEN:** 
  ```ts
  export enum PackHealthLevel { Ok='ok', Attention='attention', Blocking='blocking' }
  export interface PackHealthFact { id: string; level: PackHealthLevel; required_origin: FindingOrigin; summary: string }
  export interface PackHealth { level: PackHealthLevel; facts: PackHealthFact[] }
  export function computePackHealth(pack: ReviewPackV2): PackHealth;
  ```
  Mapeo de orígenes exigidos: `ci.* → FindingOrigin.Ci`, `specs.* → FindingOrigin.Spec`, `policy.* → FindingOrigin.Policy`, `analyzers.* → FindingOrigin.Tool`, `limits.truncated → FindingOrigin.Agent`.
- **Verificar:** suite; commit `feat(review): computePackHealth pura con hechos deterministas del pack`.

#### T4.2 — Regla de acknowledgment en `validateReview` (3 veredictos intactos)
- **Archivos:** `src/review/validate.ts`; `src/types/review.types.ts` (`ReviewValidationOptions.pack?: ReviewPackV2`); test `src/__tests__/review-validate.test.ts`.
- **RED:** (a) pack con `ci.failure` y Review sin finding `origin: ci` ⇒ `valid:false`, error `health_unacknowledged:ci.failure`; (b) con finding `origin: ci`, severidad `blocker|important` ⇒ válida y veredicto `changes_required`; (c) `ci.pending` sin acknowledgment ⇒ inválida (`health_unacknowledged:ci.pending`); con finding `origin: ci` aunque sea `nit` ⇒ válida; (d) `specs.unavailable` sin acknowledgment ⇒ inválida (no veto duro); con finding `origin: spec` `nit` ⇒ válida; (e) `limits.truncated` sin acknowledgment ⇒ inválida; (f) **exención**: sin `pack` (o `worktree_path`) no se aplica la regla y la salida ya es `publishable:false` (F1); (g) `policy.rules` puede relajar `ci.pending/no_checks` a informativo (campo ya parseado en `policy.ts:469-473`).
- **GREEN:** si `options.pack` está: `health = computePackHealth(pack)`; por cada fact `attention|blocking`, exigir al menos un finding del Review con `origin === fact.required_origin` y (si `blocking`) severidad `blocker|important`; si falta, `errors.push({ code: 'health_unacknowledged', ... })` con el `facts[].id`. **`computeVerdict` no cambia de firma ni ve el pack.** El pipeline de F3 pasa `pack`, así que toda publicación validada queda cubierta.
- **Verificar:** `src/__tests__/review-gate.test.ts` sin cambios (3 veredictos); suite; commit `feat(validate): regla de acknowledgment de salud del pack`.

#### T4.3 — `parse_failed` en analyzers + filtrado de diagnostics (ARQ-12)
- **Archivos:** `src/types/review.types.ts:49-54` (añadir `CoverageStatus.ParseFailed`); `src/review/analyzers/eslint.ts:124-140,827-835` (y knip/dependency-cruiser); `src/review/pack.ts:226-249,314-329`; tests `src/__tests__/review-analyzers-*.test.ts`, `review-pack.test.ts`.
- **RED:** salida JSON malformada/truncada de un analyzer ⇒ status `parse_failed` (no `ran` con 0 diagnósticos); diagnósticos con `path` fuera de `changed_files` conservados se descartan; cobertura total cuadra.
- **GREEN:** `parseEslintOutput` devuelve error de parseo → `parse_failed`; filtro por `changed_files` tras truncado.
- **Verificar:** suite; commit `fix(analyzers): parse_failed explícito y diagnostics limitados a archivos conservados`.

#### T4.4 — Evals/baseline actualizados y documentados
- **Archivos:** `evals/` (harness y baseline), `evals/eval-v3-*.md` nuevo informe, `openspec/changes/gate-review-health/specs/...`.
- **RED/GREEN:** correr el set dorado con la regla nueva: los packs offline (`ci: unavailable`) pasan a exigir acknowledgment → el veredicto típico se mueve de `looks_good` a `looks_good_with_notes` (o la review debe incluir el finding `origin: ci`); se documenta como **cambio de gate/versión, no como regresión del modelo**; re-simular el caso histórico #39 (`tasks.md:122`: CI `pending` → `looks_good`) y demostrar que ya no puede pasar.
- **Verificar:** evals re-corridos y anexados; commit `test(evals): baseline v4 con acknowledgment de salud`.

**Aceptación F4:** ningún pack con hecho `attention|blocking` sin acknowledging valida; `computeVerdict` sigue siendo puro con 3 veredictos; renderer v1 byte-idéntico; caso #39 imposible; analyzer roto nunca equivale a "clean"; `openspec validate gate-review-health --strict` verde.

---

### F5 — `unify-review-runtime` (ARQ-15, ARQ-13 parcial, ARQ-11, ARQ-8)

**Objetivo:** un solo runtime para MCP y CLI, un solo lexer YAML, retry correcto y un solo clon por corrida.
**Spec deltas:** `review-pack/spec.md` (paridad MCP/CLI), `submit-review/spec.md`/`pr-management/spec.md` (retry sólo en lecturas), `review-verdict/spec.md` (singleflight documentado).
**Reversible:** sí — refactor interno con la suite como red.
**Riesgo:** bajo-medio — concurrencia nueva (singleflight, reuso de worktree) con cleanup en `finally`.

#### T5.1 — `ReviewPackService` compartido tool/CLI (ARQ-15)
- **Archivos:** nuevos `src/review/pack-service.ts`, `src/types/review-service.types.ts`; `src/tools/get-review-pack.ts:25-74`; `src/cli/review-pack.ts:130-158`; tests `src/__tests__/review-cli.test.ts`, `review-pack.test.ts`.
- **RED:** para el mismo head, la tool MCP y el CLI producen packs **byte-idénticos** (mismo `source_hash`); la tool no lee `process.env`.
- **GREEN:** `buildPack(query: BuildPackQuery): Promise<Result<ReviewPackV1|ReviewPackV2, ReviewError>>`; ambos adaptadores llaman al servicio; resolución de env sólo en `index.ts`/`main` del CLI.
- **Verificar:** suite; commit `refactor(review): ReviewPackService compartido por tool y CLI`.

#### T5.2 — Ports obligatorios en la ruta de review (ARQ-15)
- **Archivos:** `src/tools/get-review-pack.ts:58-72`, `validate-review.ts:105,109`, `src/review/pipeline.ts`; `src/types/review.types.ts:355-361,672-675,364-368,28-32`.
- **RED:** test que inyecta un cliente falso y verifica que la tool nunca toca `process.env`; `getBaseUrl()` viene del puerto (no de `process.env.GITEA_BASE_URL`).
- **GREEN:** tipar tools contra `ReviewPackClient`/`GiteaReviewPort`; `Client` los satisface; las 12 tools CRUD siguen con `Client` concreto.
- **Verificar:** suite; commit `refactor(tools): ruta de review dependiente de ports, env sólo en el composition root`.

#### T5.3 — Retry por método (ARQ-8)
- **Archivos:** `src/client.ts:112-146`; test `src/__tests__/client.test.ts`.
- **RED:** `POST /pulls/{n}/reviews` con 500 ⇒ **un solo** fetch (no reintenta); `PATCH` con 429 + `Retry-After` ⇒ reintenta; `GET` con 500 ⇒ reintenta; `GET` con 429 ⇒ reintenta.
- **GREEN:** `retryable = status === 429 || (method !== 'POST' && method !== 'PATCH' && status >= 500)`; respetar `Retry-After`; el estado `unknown` de F3 cubre las mutaciones inciertas.
- **Verificar:** suite; commit `fix(client): retry sólo en lecturas ante 5xx; mutaciones sólo 429`.

#### T5.4 — `yaml-lite.ts` único (ARQ-11)
- **Archivos:** nuevo `src/review/yaml-lite.ts`; `src/review/policy.ts:39-374`; `src/review/analyzers/eslint.ts:243-618`; tests golden `review-policy.test.ts`, `review-analyzers-eslint.test.ts`.
- **RED:** ambos callers pasan los mismos goldens (comillas, escapes, listas, comentarios, valores inválidos) por el lexer único; dos casos hoy divergentes (`policy.ts:39-88` vs `eslint.ts:243-282`) producen la misma salida.
- **GREEN:** extraer el subconjunto; ambos importan el módulo; sin dependencia YAML nueva.
- **Verificar:** suite; commit `refactor(review): lexer YAML-lite único para policy y eslint`.

#### T5.5 — `ReviewContext` con singleflight y reuso de worktree (ARQ-13)
- **Archivos:** nuevo `src/review/context.ts` (+ tipos); `src/review/pack.ts:301-347`; `src/tools/validate-review.ts:108-116`; tests de concurrencia.
- **RED:** dos llamadas simultáneas para el mismo `(owner,repo,head_sha)` disparan **un** `git clone` (contador en el runner espía); pack+validate en una corrida hace **un** clon, no dos (hoy `pack.ts:304` + `validate-review.ts:108`); cleanup en `finally` y lease idempotente.
- **GREEN:** `ReviewContext.acquire({owner,repo,head_sha, token})` → promesa compartida + lease con `dispose()`; pipeline y validate la usan; `prNumber` fallback `refs/pull/<n>/head` se mantiene.
- **Verificar:** suite; commit `feat(review): ReviewContext con singleflight y reuso de worktree`.

**Aceptación F5:** tool y CLI comparten servicio y producen el mismo pack; ninguna tool de review lee `process.env`; POST no reintenta 5xx; un solo lexer YAML; un clon por (head, corrida).

---

### F6 — `scale-review-runtime` (opcional; sólo tras F0–F5 verdes)

**Objetivo:** endurecer estado a escala y herramientas de apoyo; todo con benchmark antes/después.
**Spec deltas:** `review-publication/spec.md` (persistencia de estados), nueva tool `get_cached_review` si se decide.
**Reversible:** sí (flag); las hipótesis de rendimiento se miden, no se asumen.

- **T6.1 — `PublicationStore` durable** (archivo atómico con clave de publicación): RED crash simulado antes/después del POST ⇒ al reiniciar, `unknown` se reconcilia contra Gitea por marcador; nunca duplica.
- **T6.2 — `get_cached_review` (read-only, opcional)**: RED hit devuelve la review validada por `(owner,repo,head_sha,evidence_hash,prompt_hash,model_id)`; miss es resultado normal, no error; count de tools 20→21.
- **T6.3 — Escala**: semáforos global/por repo, cola acotada, `bare-mirror` por repo con locks, LRU; **primero benchmark** (repos grandes, N ticks concurrentes) y sólo se adopta lo que mida mejora; partial clone/`--depth` queda fuera (toca `merge-base`) hasta evaluación aparte.

---

## 4. Protocolo de ejecución

1. **Orden:** F0 → F1 → F2 → F3 → F4 → F5 → (F6). No se abre la siguiente hasta que la anterior esté
   mergeada en `archivo-redactor` con CI verde. Dentro de cada fase, tareas en orden; una tarea = un
   ciclo RED-GREEN-REFACTOR verificado (la regla de `openspec/config.yaml`).
2. **Ramas:** `task/<n>-<slug>` desde `archivo-redactor`; base del PR: `archivo-redactor` (no `main`).
   Título convencional (`feat(review): …`, `fix(...)`, `refactor(...)`, `docs(...)`, `test(...)`).
   Un PR por change (o por grupo de tareas, como manda `openspec/config.yaml`: commit por grupo de tareas).
3. **PR:** body del template `.gitea/PULL_REQUEST_TEMPLATE.md` completo; tasks marcadas; TDD Verification
   con la salida real de los comandos; pasa por la gate de tecolote (se publica su review; **nadie auto-aprueba**).
4. **Gate de merge (humano):** Ricardo revisa y mergea. `main` no se toca; espejo GitHub no se toca.
5. **Verificación por PR:** `pnpm typecheck && pnpm test && pnpm build`; `openspec validate <change> --strict`;
   `openspec validate --all --strict` al cerrar la fase; evals re-corridos cuando la fase toca gate/harness (F1, F4).
6. **Errores:** si un test no falla en RED, no se escribe implementación; si una tarea revela un hallazgo
   nuevo, se anota en `reviews/2026-12-20-arquitectura/` y se decide antes de ampliar el plan.

## 5. Riesgos globales y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Doble hash y v2 rompen comparaciones/caché histórica | `pack_version` explícito; v1 congelado y legible; ventana única de migración en F2/F3; `source_hash` es el que se ata a la publicación |
| Acknowledgment bloquea por entornos degradados (p. ej. openspec ENOENT) | `attention` exige mención, no veto; veto duro sólo `ci.failure/error` y `specs.failed`; `policy.rules` relaja `pending/no_checks` |
| Evals cambian de baseline | Se versiona el cambio de gate (F4.4); las métricas del modelo se reportan separadas de las garantías de la gate |
| Superficie MCP crece (18→20/21) | Descripciones que posicionan `publish_validated_review` como camino de review y `submit_review` como primitiva; tests de conteo deliberados |
| Concurrencia nueva (singleflight/reuso) | Tests de carrera + `finally` de cleanup preservado; lease idempotente; sin estado durable en F5 |
| Idempotencia "casi exact-once" | Se declara el límite (carrera recheck↔POST) en el spec; `unknown` + reconciliación; nunca retry ciego de POST |
| Sobrediseño | Cada patrón mapea a un ARQ; prohibidos DI/repository/outbox/plugins dinámicos; YAGNI explícito arriba |

## 6. Qué NO se toca

La tríada pura gate/validate/render y `canonical.ts` (sólo se amplían entradas; sin I/O);
`assembleReviewPack` puro separado del orquestador; worktree aislado (token por `http.extraHeader`, nunca
en URL/argv/`.git/config`, cleanup en `finally`, redacción del token); degradación con motivo en todos los
adapters; runner de analyzers sin shell/env sanitizado/process-group kill; `run_checks` opt-in por
defecto `false`; quirks Gitea 28.4 (`statuses:null → []`, `line 0 → null`, `new_position`/`old_position`,
204 sin cuerpo); `submit_review.approve` y wrappers `approve_pr`/`reject_pr`; tools inline deprecated
siguen existiendo; stdio/ESM/Node 22/pnpm; evals como métricas separadas del validador; human-in-the-loop
(tecolote nunca aprueba ni mergea).

## 7. Estado

- **Nada implementado.** Este documento es un plan; ningún change de OpenSpec está abierto.
- **Primera acción:** abrir el change `reconcile-review-contracts` (F0) y ejecutar T0.1–T0.6.
- **Criterio de cierre del plan:** las 6 fases mergeadas en `archivo-redactor`; decisión humana sobre
  merge a `main`/release y publicación del espejo (sólo después de F3, cuando ARQ-1 esté cerrado).
