# FASE 2 — Validación de hallazgos y refactor de arquitectura para tecolote

**Snapshot:** `main 236792e` (worktree `tecolote-refactor-review`, read-only). **Método:** lectura directa del código; toda afirmación sobre el estado actual cita `archivo:línea` verificable. Distingo **hecho** (leído) de **hipótesis**. No se corrió ningún comando de build/test (restricción del encargo).

---

## 1. Validación de los hallazgos altos

### ARQ-1 — "La ruta de publicación segura no es alcanzable; la alcanzable no tiene guardas" — **CONFIRMADO, y es peor de lo reportado**

Hechos verificados:

- `publishReview` existe y hace lo que dice el hallazgo: rechaza `approve`/desconocido antes de tocar el cliente (`src/review/publish.ts:12-13,42-49`), valida antes de publicar (`:51-62`), publica el evento **calculado por la gate**, nunca el pedido (`:75-90`). `grep` de `publishReview` en el repo: sólo la definición (`publish.ts:34`), tipos (`src/types/review.types.ts:677,696`), tests (`src/__tests__/review-publish.test.ts:8,110`), README/specs. **Ninguna tool MCP la llama.**
- La única tool que publica es `submit_review` (`src/index.ts:233-237`), cuyo enum acepta `approve` (`src/types/tools/submit-review.types.ts:45`) y mapea directo a `APPROVED` (`src/client.ts:370-374`) sin pasar por `validateReview` ni `computeVerdict`. El "never approve" de la gate (`src/review/gate.ts:13,21-64`) es inalcanzable desde la superficie MCP: es convención de biblioteca.
- `renderReview` y la caché tampoco salen por MCP: `createReviewCache` no tiene **ningún** consumidor de producción — sólo tests (`src/review/cache.ts:30-60`; grep: `src/__tests__/review-cache.test.ts` únicamente).
- **Agravante nuevo (no estaba en fase 1):** el consumidor productivo real —el watch externo en el perfil Hermes— **tampoco usa `publishReview`**. El change archivado documenta que la publicación del watch compone sus propios pasos (`validate_review` + renderer + scripts que importan `dist/`), no el publicador (`openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:102`). Es decir, el pipeline seguro está **doble-huérfano**: ni MCP ni el orquestador externo lo invocan; cada uno re-compone validate+render por su cuenta.
- Contradicción spec↔código que el hallazgo apuntaba y yo confirmo: `openspec/specs/review-verdict/spec.md:183-200` ("Publication safety gate": el flujo de publicación SHALL validar y renderizar antes de `submit_review`) describe un flujo que **no existe como superficie del sistema**; y `README.md:354` ("The agent submits the validated markdown through `submit_review`") lo narra como si `submit_review` exigiera validación, cosa que no hace (`src/tools/submit-review.ts:20-59` no valida nada).

Matiz de kimi que confirmo como decisión deliberada: `submit-review/spec.md:84-98` manda mantener `approve_pr`/`reject_pr` como wrappers de `submit_review({event:"approve"})` — la API genérica con `approve` es de producto, no un bug. **La corrección correcta es añadir la operación segura, no romper la genérica.**

### ARQ-2 — "`validate_review` no liga la evidencia al head real" — **CONFIRMADO**

- Rama `worktree_path`: valida con `{headDir, author, publisher}` — sin `expectedHeadSha` ni `expectedPackHash` (`src/tools/validate-review.ts:84-88`). El contrato del validador **sí soporta** ambos (`src/types/review.types.ts:590-599`, chequeos en `src/review/validate.ts:402-425`); la tool simplemente no los pasa, y su schema ni siquiera tiene campo para recibirlos (`src/types/tools/validate-review.types.ts:11-30`).
- Rama automática: pasa `expectedHeadSha` (`validate-review.ts:115`) pero **nunca** `expectedPackHash`.
- `extractPrSummary(pr)` fuera del try (`validate-review.ts:100`): puede lanzar `Error` plano si el PR viene sin shas (`src/review/pack.ts:359-361`), y ese throw escapa del handler sin `asToolError` (`src/index.ts:327` no captura).
- `withWorktree` sin `prNumber` (`validate-review.ts:108-110`): `WorktreeOptions.prNumber` existe justamente para el fallback `refs/pull/<n>/head` (`review.types.ts:324-325`, `src/review/worktree.ts:119-129`) y no se usa aquí.
- Eval tautológico confirmado: `evals/eval_tools.mjs:137-139` pasa `expectedHeadSha: review.head_sha` (y `expectedPackHash: review.pack_hash`) — el chequeo de identidad se compara consigo mismo y no puede fallar jamás.

### ARQ-3 — "La cadena ReviewPack → Review no cierra" — **CONFIRMADO**

- `DiffHunk`/`ChangedFile` no traen contenido ni hash de archivo (`src/types/review.types.ts:115-136`).
- `Review` exige evidencia con `quote` + `content_sha256` del archivo **completo** del head (`review.types.ts:491-500`; schema en `src/review/validate.ts:32-39`, verificación de hash en `:284-291`).
- El worktree se borra antes de devolver el pack: `buildReviewPack` corre dentro de `withWorktree`, cuya limpieza va en `finally` (`src/review/worktree.ts:169-178`; orquestador `src/review/pack.ts:301-347`).
- No hay tool que exponga contenido del head: las 18 tools registradas (`src/index.ts:153-262`) no incluyen nada tipo `get_head_file`; `get_pr_diff` entrega diff, no archivos completos.
- Un blocker tool-backed sólo exige `rule_id` no vacío + evidencia verificada (`src/review/validate.ts:343-371`); `Finding` no tiene campo `diagnostic_fingerprint` (`review.types.ts:503-516`) aunque `Diagnostic` sí lo tiene (`review.types.ts:265-275`) — el origen tool-backed queda sin ligazón verificable al diagnóstico concreto.

**Consecuencia práctica verificada en la historia del proyecto:** el único flujo que hoy produce evidencia completa es el watch externo, que sale del contrato MCP (`tasks.md:102`: helpers propios `evidence`/`validate` con `review_artifact.py` fuera del repo). Un cliente "sólo-pack" no puede cumplir el contrato de evidencia.

### ARQ-4 — "La gate ignora CI, specs, cobertura y truncado" — **CONFIRMADO, con evidencia histórica dura**

- `computeVerdict(findings, author, publisher)` sólo cuenta severidades (`src/review/gate.ts:21-64`); no recibe el pack. `limits.truncated`, `ci.state`, `specs.validation.exit_code`, `coverage` y `policy.status` no existen para la gate.
- Los diagnósticos deterministas de los analyzers caen en `pack.diagnostics` (`pack.ts:249`) y nadie los convierte en findings con reglas: la decisión de si un `timed_out`/`pending` importa queda en el LLM.
- **Caso histórico real (leído, no inferido):** en el rollout shadow de 16-dic, #39 se revisó con CI `pending` y veredicto `looks_good`, y en los **8 packs** `specs.validation/list` quedaron `unavailable` (spawn ENOENT) con veredictos `looks_good`/`looks_good_with_notes` igualmente (`openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:122-123`). El sistema publicó sellos verdes sobre packs degradados.

Matiz que añado: la degradación de `openspec` en ese caso fue un problema de PATH del monitor, no del código — pero eso es justo el punto: como la gate no ve la salud, un entorno mal configurado produce `looks_good` en lugar de `incomplete`.

### ARQ-5 — "Las tools inline confunden `review_id` con `comment_id`" — **CONFIRMADO**

- `Client.inlineComment` delega en `submitReview` y devuelve `{ id: result.id }` donde `result` es la respuesta de `POST /pulls/{n}/reviews` — el **id de la review**, no del comentario (`src/client.ts:423-439`). `inlineSuggestion` hereda el error (`client.ts:444-455`).
- El spec exige "returns the comment ID" (`openspec/specs/pr-management/spec.md:88-100`, y `:109` para suggestions).
- Los tests mockean el método del cliente, no la delegación real, así que el bug es invisible al suite: `src/__tests__/tools/inline-comment.test.ts:18-34` mockea `inlineComment → {id:456}` y asserta `{id:456}`.

---

## 1.b Validación de hallazgos estructurales (muestreo de medios/bajos)

- **ARQ-6 — CONFIRMADO, y es violación de spec, no sólo volatilidad.** `canonicalizePayload` excluye sólo `symbols` y metadata volátil (`pack.ts:101-113`); `ci` y `specs` (stdout normalizado de `openspec`, `pack.ts:69-90,234-253`) **entran al hash**. Eso contradice `openspec/specs/review-pack/spec.md:48-55` ("Two builds of the same head_sha, pack_version and policy content SHALL produce … the same pack_hash"): un CI `pending→success` con mismo head/policy cambia el hash. En sentido inverso, una policy inválida se reduce a defaults + string de error (`src/review/policy.ts:497-513`) sin hash del documento crudo → dos `.tecolote.yaml` inválidos distintos con el mismo mensaje comparten hash (contra spec `:62-64`).
- **ARQ-13 — CONFIRMADO.** Sin lock/estado en el repo; caché `Map` sin consumidor productivo (`cache.ts:30-60`); cada pack clona (`pack.ts:304` → `worktree.ts:101`) y `validate_review` vuelve a clonar (`validate-review.ts:108-117`); el estado/watch/dedup vive en el perfil Hermes fuera del worktree (`tasks.md:100-108`; `scripts/` del repo sólo contiene `test-tool.sh`).
- **ARQ-15 — CONFIRMADO.** Orquestación duplicada tool/CLI (`src/tools/get-review-pack.ts:25-74` vs `src/cli/review-pack.ts:130-158`); la tool tipa `Client` concreto aunque el puerto `ReviewPackClient` existe (`get-review-pack.ts:18` vs `review.types.ts:355-361`; igual en `validate-review.ts:70`); `validate_review` arma el source con `process.env.GITEA_BASE_URL` en vez del cliente (`validate-review.ts:105`) — matiz: `get_review_pack` **sí** prefiere `client.getBaseUrl()` y sólo cae a env (`get-review-pack.ts:58-61`), pero el token siempre sale de env (`:72`); mapa de eventos duplicado (`src/tools/submit-review.ts:7-11` vs `client.ts:370-374`).
- **ARQ-14 — CONFIRMADO.** `SubmitReviewResult` de tool es interfaz vacía (`submit-review.types.ts:59`) mientras el cliente tiene otra `SubmitReviewResult` con campos (`client.types.ts:60-65`); `approvePR/rejectPR` devuelven `{state}` (`client.ts:407-417`) vs spec que exige "return the review id" (`submit-review/spec.md:90,98`); spec espera estados `"approved"/"changes_requested"` (`pr-management/spec.md:123,137`) vs enum `APPROVED/REQUEST_CHANGES` (`client.types.ts:24-30`); `docs/evals.xml:4,10,22` sigue diciendo "exactly 9 tools" contra 18 registradas.
- **ARQ-7 — CONFIRMADO.** Sólo blockers exigen evidencia (`validate.ts:343-371`; el array de evidencia admite vacío, `validate.ts:56`); la evidencia no se contrasta con el `path`/rango del finding (`validate.ts:194-294` verifica existencia/bounds/quote/hash del archivo citado, nunca que coincida con `finding.path` ni con `changed_line_ranges`); `render.ts:182-188` emite inline comments con `.filter().map()` **sin agrupar por `(path,line)`** — el test lo codifica como esperado: dos findings en `b.ts:1` producen dos comentarios anclados a la misma línea (`src/__tests__/review-render.test.ts:77-82`), y `README.md:348` promete "non-overlapping inline comments".
- **ARQ-8 — CONFIRMADO (hecho del código); efecto real = hipótesis.** `request` reintenta `429 || >=500` sin distinguir método (`client.ts:112-146`); `post`, `postNoContent` y `patch` pasan por ahí (`client.ts:190-202,267-270`), así que crear reviews/PRs/replies se reintenta igual que un GET. Si el 5xx llegó *después* de aplicar la mutación, el retry duplica (hipótesis: depende del servidor/proxy).
- **ARQ-9, 10, 16, 17, 18, 19 — CONFIRMADOS** en muestreo: throws fuera de try (`create-pr.ts:13-20`, `inline-comment.ts:15-20`) con el caso alcanzable en `validate-review.ts:100`; `GET /reviews` sin paginar + `Promise.all` por review (`client.ts:221-248`) contra `review-threads/spec.md:9` ("every review"; el límite por defecto de Gitea = **hipótesis**, 50); doble registro de tools (`index.ts:153-262` + `:264-283`, con degradación a mensaje críptico si falta una entrada, `:318-325`); cursor decodificado dos veces (`client.ts:272-277` + `tools/list-prs.ts:26-27`); campos muertos declarados (`review.types.ts:304-307`) y nunca poblados (`pack.ts:121-128` los destruye, `:234-253` no los setea); tipos inline contra la regla (`openspec/config.yaml:14-17`): `CliFlags` (`cli/review-pack.ts:23-31`), `SymbolsSectionContext` (`symbols.ts:49-57`), `CanonicalPackPayload` (`pack.ts:93-95`).
- **ARQ-11 — CONFIRMADO.** Dos lexers YAML artesanales con semánticas **divergentes**: `policy.ts:39-88` (toggle simple de comillas) vs `eslint.ts:243-282` (maneja `''` escapado y `\`), y ciclo preflight/run/timeout duplicado entre adapters (`knip.ts:280-344` y par en dependency-cruiser).
- **ARQ-12 — CONFIRMADO.** `parseEslintOutput` traga JSON malformado → `[]` (`eslint.ts:124-140`), y el adapter reporta coverage `ran` con cero diagnósticos (`eslint.ts:827-835`); los diagnósticos no se filtran a los archivos conservados tras truncado (`pack.ts:226-232` trunca `changed_files`, los diagnostics sólo se ordenan/dedupean).

**Ningún hallazgo alto se rechaza.** Correcciones de matiz: ARQ-6 es más grave de lo escrito (viola spec, no sólo "es volátil"); ARQ-1 es más grave de lo escrito (el pipeline seguro tampoco lo usa el consumidor productivo externo); ARQ-15 tiene un matiz a favor de `get_review_pack` (prefiere `client.getBaseUrl()` antes que env, `get-review-pack.ts:58-61`).

---

## 2. Arquitectura objetivo

Principio rector: **el núcleo determinista ya existe y es bueno; el problema es que el sistema no obliga a pasar por él.** El refactor no reescribe el núcleo: lo convierte en el único camino *alcanzable* para publicar, formaliza las fronteras que ya están a medias, y trae al repo la orquestación/estado que hoy vive fuera.

Restricciones duras del repo que el diseño respeta: sin frameworks de DI, sin clases (salvo errores tipados), una función por tool, tipos en `*.types.ts`, stdio-only (`openspec/config.yaml:4-17`). Por eso los patrones son **funcionales y de módulo**, no.enterprise.

```
┌───────────────────────── COMPOSITION ROOT (único) ─────────────────────────┐
│  src/index.ts (MCP stdio)                    src/cli/review-pack.ts (CLI)    │
│  env GITEA_* → Client → ports → servicios    env → Client → ports            │
│  ÚNICO registry de tools (name+desc+schema   misma resolución de env         │
│  +jsonSchema+handler en una entrada)                                         │
└──────────────┬──────────────────────────────────────────┬───────────────────┘
               │ 1 call per request                        │ mismo servicio
               ▼                                            ▼
┌───────────────── SUPERFICIE (adapters finos: parse → caso de uso → ok/asToolError)
│ src/tools/*.ts  (18 hoy + publish_review + get_head_file)                    │
│ - dependen de PORTS (ReviewPackClient, ReviewPublisherClient, GiteaReviewPort)
│ - nunca de process.env; nunca orquestan: delegan                          │
└──────────────┬──────────────────────────────────────────────────────────────┘
               ▼
┌───────────────── CASOS DE USO / ORQUESTACIÓN (nuevo, delgado) ──────────────┐
│ ReviewPackService   : getPR→summary→CI→buildReviewPack (única copia,        │
│                      usada por tool MCP y CLI)                              │
│ ReviewPipeline      : resolve→validate(expectedHeadSha[,pack])→render→      │
│                      publish(publishReview) — el único camino de publicación│
│                      segura; idempotente por clave natural                 │
│ ReviewContext       : por (owner,repo,head_sha): singleflight, worktree     │
│                      reutilizable dentro de la corrida, caché de review     │
│                      (consumidora real de src/review/cache.ts)              │
└──────┬───────────────────────────────┬──────────────────────────────────────┘
       │ ports estrechos               │ llama sólo funciones puras
       ▼                               ▼
┌──────────── ADAPTERS I/O ─────────┐ ┌──────────── NÚCLEO PURO ──────────────┐
│ src/client.ts (Gitea HTTP)        │ │ gate.ts · validate.ts · render.ts    │
│  retry: GET≠mutación               │ │ canonical.ts · pack.ts (assemble)    │
│ src/review/worktree.ts (git)      │ │ + NUEVO: pack-health.ts (señales     │
│ ci.ts · specs.ts · symbols.ts     │ │   deterministas del pack)            │
│ analyzers/* (registry existente)  │ │ SIN I/O, SIN env, SIN reloj.          │
│ yaml-lite.ts (lexer único, NUEVO) │ │ Aquí vive el determinismo.            │
└───────────────────────────────────┘ └──────────────────────────────────────┘
```

**Dirección de dependencias:** superficie → casos de uso → {puertos I/O, núcleo puro}. El núcleo no importa nada de arriba (hoy ya es así para gate/validate/render: `gate.ts` no tiene I/O — verificado `gate.ts:1-64`). Los puertos ya existen a medias (`ReviewPackClient`, `ReviewPublisherClient`, `CommandRunner`, `AnalyzerCommandRunner`: `review.types.ts:355-361,672-675,364-368,28-32`) — el refactor los hace obligatorios en la ruta de review.

**Dónde vive el determinismo (inalterable):** `computeVerdict`, `validateReview`, `renderReview`, `canonicalJson`/`computePackHash`, `assembleReviewPack` y el nuevo `computePackHealth`. Todo lo nuevo (servicios, contexto, tool) es I/O-traductor alrededor; ninguna pieza nueva entra al hash salvo decisión de versión explícita (§4, F3).

**Dueños de responsabilidad:**

| Responsabilidad | Dueño | Hoy |
|---|---|---|
| Resolver env/credenciales | composition root (`index.ts`, `cli`) | regado: `get-review-pack.ts:72`, `validate-review.ts:105,109` |
| Orquestar pack | `ReviewPackService` | duplicada tool/CLI (ARQ-15) |
| Publicar review | `ReviewPipeline` → `publishReview` | inalcanzable (ARQ-1) |
| Identidad head/pack | `validateReview` con `expected*` obligatorios en pipeline | opcional y no pasado (ARQ-2) |
| Salud del pack → señal | `computePackHealth` (puro) + regla del validador | nadie (ARQ-4) |
| Estado por head / dedup | `ReviewContext` (singleflight + caché) | fuera del repo (ARQ-13) |
| Superficie MCP | registry único | doble registro (ARQ-16) |

---

## 3. Patrones propuestos (cada uno cierra un ARQ nombrado)

**P1 — Pipeline por etapas + tool `publish_review`.** Cierra **ARQ-1** (y consume la caché de ARQ-13). El pipeline ya existe como funciones sueltas (`pack.ts:301-347`, `validate.ts:381-481`, `render.ts:153-190`, `publish.ts:34-99`); lo que falta es (a) una composición única y (b) exponerla. **Compra:** el "never approve" pasa de convención a restricción del sistema para quien use la tool; el watch externo deja de re-componer validate+render (hoy `tasks.md:102`); la caché gana su primer consumidor. **Cuesta:** una tool más en superficie (tests que pinean 18: `src/__tests__/index.test.ts`, `integration.test.ts` — actualización deliberada), decisión de producto sobre naming. **Cuándo NO:** si el producto decidiera que la publicación siempre es externa al servidor MCP; entonces el entregable mínimo es documentar `submit_review` como "no pasa la gate" y exportar el pipeline por CLI — pero eso deja ARQ-1 a medias y el brief lo pide cerrado.

**P2 — Ports & adapters en la ruta de review (hexagonal funcional).** Cierra **ARQ-15**. No es nuevo: es terminar lo empezado (`ReviewPackClient` ya existe y `Client` lo satisface, `review.types.ts:355-361`). Las tools de review dejan de tipar `Client` y de leer `process.env` (`get-review-pack.ts:58-72`, `validate-review.ts:105,109`); el env se resuelve una vez en `createServer`/`main`. **Compra:** una sola orquestación MCP/CLI; tests de tools sin env ni HTTP real (el patrón ya se usa: `get-review-pack.ts:21-22` inyecta `builder`, `validate-review.ts:72-75` inyecta `validate`). **Cuesta:** plumbing de tipos. **Cuándo NO:** no aplicar a las 12 tools CRUD de PRs — para `create_pr`/`update_pr`/etc. el `Client` concreto es suficiente y el plumbing no compra nada (mantenerlas como hoy, delegando en `asToolError`).

**P3 — Contexto por head + singleflight (`ReviewContext`).** Cierra **ARQ-13**. Factory funcional (ya hay precedente de factory sin clases: `cache.ts:30-60`). Por `(owner,repo,head_sha)`: coalesce builds concurrentes del mismo pack, reutiliza el worktree dentro de una corrida pack+validate (hoy se clona dos veces: `pack.ts:304` y `validate-review.ts:108`), y monta la caché de review como store inyectable (la firma ya lo permite, `cache.ts:30-32`). **Compra:** a escala (muchos PRs, ticks del watch cada 30 min según `tasks.md:103`), elimina clones redundantes y duplicaciones de pack. **Cuesta:** concurrencia (es el riesgo alto que marca la propuesta 9 de fase 1). **Cuándo NO:** no convertir esto en daemon/DB — estado en-proceso + store inyectable basta; el estado *durable* (watch) sigue fuera, pero consumiendo contratos del repo.

**P4 — Idempotencia de publicación por clave natural (outbox-lite).** Complementa **ARQ-8/ARQ-1**. La clave `(owner, repo, head_sha, pack_hash, prompt_hash, model_id)` ya existe (`cache.ts:11-19`, spec `review-verdict/spec.md:159-161`); `ReviewPipeline` rehúsa publicar dos veces la misma clave sin `force` (misma semántica que el `force` del caché, `cache.ts:37-39`). **Compra:** los retries de red y los ticks repetidos del watch no duplican reviews. **Cuesta:** casi nada — reusa el caché existente. **Cuándo NO:** no construir outbox durable/cola; si el servidor muere a mitad, la pérdida es aceptable (el humano ve la review publicada o no).

**P5 — Política de retry por método (lectura vs mutación).** Cierra **ARQ-8**. `request` ya distingue timeout (`client.ts:122-129`); añade la dimensión método: GET reintenta 429+5xx con backoff (hoy, `client.ts:135-144`); POST/PATCH reintentan **sólo 429 con Retry-After** (un 429 no aplicó la mutación; un 5xx sí pudo). **Compra:** elimina la clase de duplicación "crear review dos veces". **Cuesta:** tres líneas de firma. **Cuándo NO:** nunca desactivar el retry de GET — es el que sostiene `list_review_comments` con fan-out.

**P6 — Máquina de estados explícita del flujo de review.** Cierra la parte de **ARQ-13** que es *auditabilidad*: hoy el estado (`pack-error`, `proposed`/`published`, shadow) vive en el perfil externo (`tasks.md:100,120-124`). Propuesta: enum `ReviewFlowStatus` (`pack_built | pack_error | validated | published | refused_health | refused_stale | duplicate`) devuelto por el pipeline y registrado en la salida de la tool, sin persistencia en el servidor. **Compra:** el watch externo consume un contrato del repo en vez de inventar estados; `pack-error` deja de ser una convención de un script Python fuera de control de versiones. **Cuesta:** un enum + render del estado. **Cuándo NO:** no persistir transiciones en el proceso stdio ni hacer event sourcing — es un enum reportado, no un orquestador durable.

**P7 — Result types / validación que no lanza, en todos los bordes.** Cierra **ARQ-9**, parte de **ARQ-14**. El patrón ya existe y es bueno (`ValidationReport` que nunca lanza por datos, `validate.ts:374-380`; adapters que nunca lanzan, `registry.ts:76-99`). Regla: las tools lanzan sólo errores de programador; todo dato adverso es valor de retorno con `reason`. Con eso: `extractPrSummary` al try (`validate-review.ts:100`), throws preventivos dentro del try o eliminados (Zod ya los cubre en `create-pr.ts:13-20`, `inline-comment.ts:15-20`), catch-all del handler en el composition root (`index.ts:327`), y payloads tipados por tool en `*.types.ts` (matar la interfaz vacía `submit-review.types.ts:59`). **Cuándo NO:** no introducir un tipo `Result<T,E>` genérico global — el repo ya tiene su convención (`ok/asToolError`, `tool-error.ts:5-27`); extiéndase, no se sustituya.

**P8 — Registry compartido de adaptadores + lexer YAML único.** Cierra **ARQ-11**, **ARQ-12**. El registry de analyzers ya es el patrón correcto (`registry.ts:22-55`): (a) extraer el subconjunto YAML a `src/review/yaml-lite.ts` con una sola semántica de comillas/escapes (hoy `policy.ts:39-88` ≠ `eslint.ts:243-282`); (b) extraer el ciclo preflight/available/run a un helper compartido por adapters (`knip.ts:280-344` y su gemelo en dependency-cruiser); (c) status de cobertura `parse_failed` para salida inválida de analyzers (hoy JSON malformado = `[]` + `ran`, `eslint.ts:135-137,827-835`), y filtrado de diagnósticos a `changed_files` conservados. **Compra:** cero diagnósticos deja de ser ambiguo ("limpio" vs "roto"); la salud de P9 puede ver el `parse_failed`. **Cuesta:** enum cerrado de cobertura cambia (`review.types.ts:49-54`) → spec delta. **Cuándo NO:** no convertir esto en sistema de plugins dinámicos — registry estático de ES modules, como manda el repo.

**P9 — Señal de salud del pack como regla del validador (gate pura de 3 veredictos).** Cierra **ARQ-4** sin ensuciar la gate. Nueva función pura `computePackHealth(pack): PackHealth` (hechos: `ci.state` failure/error/pending/no_checks; `specs.validation.status/exit_code`; `policy.status: invalid`; `coverage.analyzers[]` con `timed_out/parse_failed`; `limits.truncated`) y una regla de **acknowledgment forzado** en `validateReview`: si el pack tiene salud roja, el Review **debe** contener ≥1 finding de origen correspondiente (`ci` para CI, `spec` para openspec, severidad ≥ important si `ci.state ∈ {failure,error}`), o la validación falla con error nombrando el hecho ignorado. **Compra:** el caso #39 (CI `pending` → `looks_good`, `tasks.md:122`) se vuelve imposible sin que el modelo lo declare; todo es determinista y auditable en el reporte. **Cuesta:** el validador necesita el pack como input (hoy no lo recibe, `review.types.ts:590-599`) — el pipeline se lo pasa; el flujo "worktree_path" sin pack queda exento (declararlo en el spec). **Alternativa rechazada:** veredicto cuarto `incomplete` + sello extra: rompe el enum cerrado de veredictos, la caché, los evals y el renderer a la vez; el acknowledgment logra la garantía con la mitad del costo. **Cuándo NO:** si se decide que el CI nunca debe bloquear (política de producto), entonces sólo el acknowledgment informativo para `pending/no_checks` y bloqueo duro únicamente para `failure/error` — configurable vía `policy.rules` (campo ya parseado, `policy.ts:469-473`, hoy advisory).

**P10 — Hash con semántica explícita (`source_hash` vs evidencia volátil).** Cierra **ARQ-6**. `pack_hash` pasa a cubrir las secciones estables del head (repo/shas/changed_files/specs normalizados/policy+`policy.raw_sha256`/limits/coverage/diagnostics) y **excluye `ci`** (queda en el pack como dato visible, fuera del hash), reconciliando código con `review-pack/spec.md:48-55`. `pack_version` sube a `v2` (`review.types.ts:35-37`). **Compra:** el bind `review.pack_hash ↔ pack` en `publish_review` se vuelve confiable (con `ci` en el hash, verificar el pack en el momento de publicar fallaría por un `pending→success` — ARQ-6 es prerrequisito de ARQ-1 bien hecho); dos policies inválidas distintas dejan de colisionar (hash del documento crudo). **Cuesta:** invalida caché y comparaciones históricas — riesgo alto, por eso va en fase propia (F3) con `pack_version` como guard. **Cuándo NO:** si el ecosistema de artefactos ya publicados (packs en el watch) debiera seguir siendo verificable contra el nuevo hash — se mantiene capacidad de re-hashear v1 en el transition o se declara ruptura única.

**P11 — Composition root único + registry único de tools.** Cierra **ARQ-16**, previene la clase. Una entrada `{name, description, inputSchema, inputJsonSchema, handler}` por tool (el Zod schema viaja con el registro; se elimina `inputSchemasByName`, `index.ts:264-283`); catch-all alrededor del handler (`:327`). Trivial de hacer, cero riesgo, primero en la cola.

**Patrones considerados y rechazados** (para que conste): *repository/unit-of-work genérico* — el "repositorio" ya es `Client` y es bueno; una abstracción adicional sobre Gitea completa es plumbing sin hallazgo que la justifique. *Event sourcing/outbox durable* — no hay inbox ni cola; la clave natural + singleflight cubre la necesidad real. *Message bus/daemon* — el transporte es stdio por regla (`openspec/config.yaml:8`). *DI framework* — prohibido explícitamente (`openspec/config.yaml:5`). *Máquina de estados persistente en el servidor* — P6 es enum reportado, no orquestador.

---

## 4. Diseño a nivel spec

### 4.1 Tipos nuevos/cambiados (firmas; todos en `src/types/review.types.ts` o `src/types/tools/*`)

```ts
// Salud del pack (P9) — determinista, derivado del pack, sin I/O
export interface PackHealth {
  ci: CiState;                       // estado crudo del snapshot
  specs_unavailable: boolean;        // specs.validation.status !== 'ran'
  specs_failed: boolean;             // ran && exit_code !== 0
  policy_invalid: boolean;
  analyzers_degraded: string[];      // tools con timed_out | parse_failed
  truncated: boolean;               // limits.truncated
}
export function computePackHealth(pack: ReviewPackPayload): PackHealth;  // src/review/pack-health.ts

// Validación con pack (ARQ-4): el pipeline SIEMPRE pasa el pack
export interface ReviewValidationOptions {
  headDir: string; author: string; publisher: string;
  expectedHeadSha?: string; expectedPackHash?: string;
  pack?: ReviewPack;                 // NUEVO: habilita la regla de acknowledgment
}

// Identidad de evidencia (ARQ-3)
export interface ChangedFile {
  // ...campos actuales (review.types.ts:125-136)...
  content_sha256?: string;           // NUEVO: hash del archivo completo en head (entra al pack_hash)
}
export interface Finding {
  // ...campos actuales (review.types.ts:503-516)...
  diagnostic_fingerprint?: string;   // NUEVO: liga finding tool-backed al Diagnostic.fingerprint
}

// Flujo (P6)
export enum ReviewFlowStatus {
  PackError = 'pack_error', Validated = 'validated', Published = 'published',
  RefusedValidation = 'refused_validation', RefusedHealth = 'refused_health',
  Duplicate = 'duplicate',
}

// Hash v2 (P10)
export enum PackVersion { V1 = 'v1', V2 = 'v2' }
export interface ReviewPolicy {
  // ...actuales (review.types.ts:161-169)...
  raw_sha256?: string;               // NUEVO: hash del .tecolote.yaml crudo (aún inválido)
}

// Puerto Gitea para la ruta de review (P2) — Client ya lo satisface
export interface GiteaReviewPort {
  getPR(owner: string, repo: string, number: number): Promise<unknown>;
  getCommitStatus(owner: string, repo: string, ref: string): Promise<CombinedStatusResponse>;
  submitReview(options: SubmitReviewOptions): Promise<SubmitReviewResult>;
  getBaseUrl(): string;
}
```

Cambios de forma: eliminar `ReviewPack.generated_at`/`worktree_path` (muertos: `review.types.ts:304-307` vs `pack.ts:121-128,234-253`); `CoverageStatus` gana `ParseFailed` (`review.types.ts:49-54`); `SubmitReviewResult` (tool) deja de ser interfaz vacía (`submit-review.types.ts:59`) y se tipa con el payload real que ya imprime `submit-review.ts:43-54`.

### 4.2 Tools MCP nuevas/cambiadas

| Tool | Cambio | Cierra |
|---|---|---|
| `publish_review` **(NUEVA)** | Input: `{owner, repo, number, review, verify_pack?: boolean, publisher?, seal_base_url?}`. Comportamiento: resuelve PR → `expectedHeadSha` **siempre** → si `verify_pack`, rebuild del pack y contraste `pack_hash` → `publishReview` (nunca approve) → idempotencia por clave natural (`force` para saltar). Output: `{status, verdict, event, review_id?, inline_count, reasons}`. | ARQ-1, ARQ-13 (caché), ARQ-2 (bind real) |
| `get_head_file` **(NUEVA, read-only)** | Input: `{owner, repo, number, path, head_sha?, start_line?, end_line?}`. Output: `{content_sha256, lines}` acotado (reuso de `resolveWithin`, `validate.ts:150-163`). | ARQ-3 |
| `validate_review` **(MOD)** | Añade `head_sha`/`pack_hash` esperados utilizables también en rama `worktree_path` (`validate-review.types.ts:11-30` hoy no los admite); pasa `prNumber` a `withWorktree`; `extractPrSummary` dentro del try; source desde el puerto, no env. | ARQ-2, ARQ-9 |
| `get_review_pack` **(MOD)** | Depende de `ReviewPackClient` (no `Client`); incluye `content_sha256` por archivo cambiado; `policy.raw_sha256`. | ARQ-3, ARQ-15 |
| `inline_comment` / `inline_suggestion` **(MOD, deprecated)** | Devuelven `{review_id, comment_id: null}` con nota, o el adapter hace el `GET /reviews/{id}/comments` posterior y devuelve ids reales; spec actualizado en cualquier caso. **Ruptura deliberada** del campo `id` mentiroso. | ARQ-5, ARQ-14 |
| `list_review_comments` **(MOD)** | Pagina `GET /reviews` con el cursor existente (`pagination.ts`) hasta `MAX_PAGE` y acota el fan-out en chunks. | ARQ-10 |
| `submit_review`, `approve_pr`, `reject_pr` | **Sin cambios de comportamiento** — documentadas como API de bajo nivel que no pasa la gate (descripción de tool + README), `approve` se mantiene. | ARQ-1 (documentación honesta) |

Tests que pinean la superficie (`src/__tests__/index.test.ts`, `integration.test.ts` — 18 tools): actualización deliberada a 20 en F2/F4.

### 4.3 Cambios de OpenSpec

| Spec | Delta | Contenido |
|---|---|---|
| `review-verdict` | **ADDED** | Requirement `publish_review tool`: publica sólo reviews válidas, evento de la gate, nunca approve; idempotencia por clave; escenarios de error (invalid, stale head, duplicate, health refuse). |
| `review-verdict` | **MODIFIED** | `Review validation tool`: `validate_review` contrasta `head_sha` (y `pack_hash` cuando se pide) contra el head real también con `worktree_path`. `Publication safety gate`: ligado a la tool nueva. **ADDED**: `Pack health acknowledgment` (regla P9, con escenarios error: CI failure ignorado → invalid; pending ignorado → invalid con severidad nit exigida). |
| `review-pack` | **MODIFIED** | `Stable pack hash`: `ci` fuera del hash; `policy.raw_sha256` dentro; `pack_version: v2`. `Diff facts`: `content_sha256` por archivo. **REMOVED**: campos muertos (`spec.md:40-42`). **ADDED**: `parse_failed` en coverage; diagnostics filtrados a archivos conservados. |
| `pr-management` | **MODIFIED** | Inline comment/suggestion devuelven ids honestos (`spec.md:88-114`); estados de approve/reject reconciliados con `ReviewState` (`spec.md:123,137`). |
| `submit-review` | **MODIFIED** | Wrappers devuelven `{state}` como el código (`spec.md:90,98`) o el código se alinea — una de las dos, decidida en el change. |
| `review-threads` | **MODIFIED** | "Every review" se hace verdadero vía paginación declarada (`spec.md:9`). |
| Nuevos changes | `openspec/changes/` | Uno por fase del §5, cada uno con proposal/design/tasks RED-GREEN. |

Docs: `README.md:348` ("non-overlapping") se cumple agrupando inline comments por `(path,line)` en el renderer, **o** se retira la promesa — el diseño elige cumplirla (agrupación determinista, orden canónico dentro del grupo); `docs/evals.xml:4,10,22` (9 tools) se actualiza; `README.md:354` se reescribe para no implicar que `submit_review` valida.

### 4.4 Compatibilidad deliberada (no se rompe)

- `submit_review` con `approve` y wrappers `approve_pr`/`reject_pr`: decisión de producto archivada (`submit-review/spec.md:84-98`); el fix de ARQ-1 es la operación nueva, no la mutilación de la existente.
- Tools deprecated (`inline_comment`, `inline_suggestion`) siguen funcionando (AGENTS.md) — con salida corregida y spec actualizado.
- Contratos del núcleo (Review JSON v1, verdicts 3, seals) sin cambios de schema: `review-verdict/spec.md:23-34` intacto.
- Quirks Gitea 28.4 preservados: `statuses: null → []`, `new_position/old_position`, `line 0 → null`, 204 sin cuerpo (`client.ts:196-202`, `tool` schemas, `worktree`).

Rupturas a propósito: hash v2 (invalida caché/artefactos previos — una vez, versionada); campo `id` de tools inline; enum `CoverageStatus` ampliado; `docs/evals.xml`.

---

## 5. Plan de migración por fases

Cada fase = un change OpenSpec con RED-GREEN por tarea, CI verde antes de la siguiente (`AGENTS.md`). Los tests de conteo de tools se actualizan sólo en las fases que añaden tools.

**F0 — Higiene (horas, todo reversible, cero riesgo de datos).** Registry único de tools + catch-all del handler (P11, ARQ-16/9); `extractPrSummary` al try + `prNumber` a `withWorktree` (ARQ-2 parcial); paginar/acotar `/reviews` (ARQ-10); campos muertos fuera (ARQ-18); `evals.xml` y tipos inline a `*.types.ts` (ARQ-19); payload tipado de `submit_review` (ARQ-14 parcial). **Verificación:** suite actual + probe `scripts/test-tool.sh`; nada cambia observable salvo mensajes de error mejores. **Primer paso concreto del refactor entero: F0.**

**F1 — Cerrar el contrato de evidencia (ARQ-2/ARQ-3).** `content_sha256` por archivo en el pack + tool `get_head_file` + `expectedHeadSha/packHash` en `validate_review` (ambas ramas) + fix del eval tautológico (`eval_tools.mjs:137-139`) + `diagnostic_fingerprint` en findings tool-backed. **Valor inmediato:** un cliente sólo-pack puede producir evidencia completa sin salir de MCP. **Verificación:** tests de validación con head distinto (RED primero), eval v3 re-corrido contra el set dorado (`evals/`), E2E scratch-repo. **Reversible:** sí (campos aditivos).

**F2 — Conectar la publicación (ARQ-1).** Tool `publish_review` + `ReviewPipeline` + consumo real de la caché + idempotencia (P1/P3/P4). `submit_review` documentada como low-level. **Verificación:** modo shadow primero (precedente del watch, `tasks.md:119-124`): publicar en scratch, comparar body byte a byte contra el renderer (`review-render.test.ts:52-65` como modelo), rechazar approve/inválido/duplicado; actualizar tests de conteo 18→19 (`get_head_file` sube aquí si no entró en F1). **Reversible:** la tool es aditiva; retirarla no rompe nada.

**F3 — Semántica del hash (ARQ-6).** `pack_version: v2`, `ci` fuera del hash, `policy.raw_sha256` (P10). **Verificación:** tests "mismo head+policy ⇒ mismo hash aunque CI cambie" (hoy fallarían: `pack.ts:101-113` incluye `ci`), doble build con CI distinto en scratch, flush de caché documentado, evals re-corridos (el harness usa packs offline `ci: unavailable`, `tasks.md:113`, así que es estable bajo el cambio). **Reversible:** parcialmente — v2→v1 posible pero los artefactos v2 quedarían huérfanos; por eso se hace después de F2 para que `publish_review` con `verify_pack` nazca ya sobre el hash correcto.

**F4 — Salud en la validación (ARQ-4).** `computePackHealth` + regla de acknowledgment + `parse_failed` en analyzers + filtrado de diagnostics (P8/P9). **Verificación:** tests con packs degradados (CI failure ignorado → invalid; `pending` ignorado → invalid); re-simular el caso #39 (`tasks.md:122`) y exigir que no pueda pasar; evals para medir si el modelo se adapta al acknowledgment (métricas de estabilidad ya existen, `tasks.md:113`). **Reversible:** sí — la regla vive en el validador, no en la gate; puede relajarse por policy.

**F5 — Unificación (ARQ-15/ARQ-13/ARQ-11/ARQ-8).** `ReviewPackService` compartido tool/CLI; ports obligatorios en ruta review; env sólo en composition root; retry por método; `yaml-lite.ts` único; `ReviewContext` con singleflight y reuso de worktree pack+validate. **Verificación:** tests de concurrencia (dos builds simultáneos del mismo head ⇒ un clon), CLI y tool producen el mismo pack para el mismo head (test de paridad), mutaciones sin retry 5xx (test con mock de 500 en POST). **Reversible:** sí; es refactor mecánico con la suite como red.

Orden y dependencias: F0 siempre primero; F1 antes de F2 (publicar sin evidencia cerrada consolida el bug); F3 antes de confiar en `verify_pack` de F2 si se quiere evitar re-trabajo — en la práctica F2 puede aterrizar con `verify_pack: false` por defecto y F3 activarlo.

---

## 6. Trade-offs y riesgos

**Qué se vuelve más pesado.** Una capa de más (servicios) y más archivos de tipos — el repo ya fuerza eso (`openspec/config.yaml:14-17`), así que el coste marginal es bajo, pero `index.ts` gana wiring explícito. La superficie MCP pasa de 18 a 20 tools: más superficie para que el LLM cliente elija mal; mitigación: descripciones que posicionen `publish_review` como el camino de review y `submit_review` como primitiva. El validador con `pack` deja de ser "función suelta": su firma crece; a cambio, el acknowledgment reemplaza veredictos sintéticos.

**Pureza del núcleo.** La regla dura del diseño: nada nuevo entra a `gate.ts`/`validate.ts`(parte pura)/`render.ts`/`canonical.ts` con I/O, env o reloj. `computePackHealth` es pura por construcción (misma disciplina que `computeVerdict`, `gate.ts:21-64`). La gate sigue sin recibir el pack — recibe findings ya forzados por la regla de acknowledgment; así la gate queda simple (el objetivo 6 del brief) y la complejidad vive en el validador, donde ya viven reglas similares (`validate.ts:343-371`).

**Rendimiento a escala.** (a) *Tamaño de repo:* el coste dominante es `git clone` por pack (`worktree.ts:101`); F5 reusa el worktree dentro de la corrida (elimina el clon doble actual, `pack.ts:304` + `validate-review.ts:108`) — eso es hecho y vale la mitad de clones; ir a `--depth`/partial-clone toca `merge-base` (`worktree.ts:136-140`) y queda **hipótesis/evaluación aparte**, no parte de este refactor. (b) *Concurrencia:* singleflight por head previene N ticks del watch clonando lo mismo (hoy cada pack clona, ARQ-13); el fan-out de `list_review_comments` se acota (hoy `Promise.all` sin límite, `client.ts:238-245`). (c) *Muchos PRs:* la caché por clave natural (`cache.ts:11-19`) pasa de muerta a consumida; el store es inyectable si algún día se quiere persistente. (d) *Pack grande:* `limits.truncated` hoy invisible para la gate pasa a ser salud visible (P9) — el modelo ya no puede ignorar que no vio todo el diff.

**Riesgos principales.** 1) *Hash v2* invalida comparaciones y caché históricas — mitigado con `pack_version` y una única ventana de migración; es el cambio menos reversible, por eso va solo y documentado. 2) *Reglas de salud bloqueando publicación por accidentes de entorno*: el caso openspec-ENOENT de los 8 packs (`tasks.md:123`) habría bloqueado todo si `specs_unavailable` fuera hard-veto; el diseño lo deja como acknowledgment informativo y reserva el veto duro a `ci failure/error` + política explícita en `rules[]`. 3) *Concurrencia nueva* (singleflight, reuso de worktree): probada con tests de carrera y cleanup en `finally` preservado (`worktree.ts:169-178`). 4) *Efecto del retry POST hoy* y *límite de página de Gitea (50)*: siguen siendo hipótesis — F5 y F0 las convierten en hechos con mocks/probe.

**Qué NO se toca (verificado en este worktree, "lo que está bien"):** la tríada pura gate/validate/render (`gate.ts:21-64` sin I/O; `renderReview` determinista con orden canónico `render.ts:22-31,157` y test byte-idéntico `review-render.test.ts:52-65`); el split ensamblador-puro/orquestador (`assembleReviewPack` `pack.ts:210-254` vs `buildReviewPack` `:301-347`); el worktree aislado con token por `http.extraHeader` nunca en URL/argv/config y redacción de token (`worktree.ts:31-41,62,73`), cleanup en `finally` (`:169-179`); la degradación con motivo en todos los adapters (`ci.ts:81-88`, `registry.ts:76-99`, `policy.ts:497-513`, runner specs `specs.ts:239-248`); el runner de analyzers sin shell, env sanitizado offline (`exec.ts:34-51`); el orden canónico UTF-16 sin locale (`canonical.ts:10-23`); los quirks documentados de Gitea 28.4 (`client.ts:196-202`, `submit-review.types.ts:22-26`); `run_checks` opt-in por defecto false (`registry.ts:70-73`); los evals separados del validador y las métricas del modelo fuera de las garantías de la gate.

**Primera acción concreta recomendada:** F0 (registry único + `extractPrSummary` al try + paginación de `/reviews`), y en paralelo abrir el change OpenSpec de F1 con el test RED de `validate_review` rechazando un head distinto — es el paso más pequeño que ya da valor y desbloquea todo lo demás.