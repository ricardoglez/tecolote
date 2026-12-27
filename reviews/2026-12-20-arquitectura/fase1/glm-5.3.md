# Revisión de arquitectura — tecolote (snapshot `main` 236792e, 18-dic-2026)

## Resumen ejecutivo

tecolote tiene **dos productos en un repo**: (1) un servidor MCP de 18 tools sobre la API de Gitea, limpio y con contratos consistentes, y (2) un pipeline determinista de revisión (`ReviewPack` → `Review` JSON → validación de evidencia → gate → render → publish) que es sólido **como biblioteca** pero que **no está cableado a la superficie MCP**: `publishReview`, `renderReview` y la caché sólo se consumen desde tests y desde el bot `tecolote-watch` externo (fuera del repo). El hallazgo más grave es la **coexistencia de dos rutas de publicación divergentes**: la ruta segura (gate que nunca aprueba) no es alcanzable desde el servidor, mientras `submit_review` —la única tool que publica— acepta `event: "approve"` sin ninguna guarda. Segundo hallazgo importante: `validate_review` con `worktree_path` valida evidencia contra un directorio arbitrario sin contrastar `head_sha`/`pack_hash`, debilitando el invariant "evidencia ligada al head". Tercero: `pack_hash` absorbe el snapshot de CI y el stdout del CLI `openspec`, por lo que la afirmación del spec "mismo head ⇒ mismo hash" es más fuerte que el código. El resto son inconsistencias de frontera (errores que se saltan `asToolError`, doble registro de tools, dos parsers YAML a mano) y un drift menor README-vs-renderer. La degradación de errores (`unavailable`/`invalid`/`timed_out`) es ejemplar: nunca se traga un fallo sin registrarlo con razón.

---

## Mapa de capas y dirección de dependencias (verificado)

```
index.ts ──► tools/* ──► client.ts ──► Gitea HTTP
   │            │
   │            ├──► review/{pack,ci} ──► review/{worktree,diff,policy,specs,symbols}
   │            │                          └─► analyzers/* ──► analyzers/{exec,normalize}
   │            ├──► review/validate ──► review/gate
   │            └──► pagination.ts
   cli/review-pack.ts ──► client.ts + review/pack + review/ci
   review/publish ──► review/{validate,render} + client.types (submitReview)
   review/cache (standalone, sin consumidores en src/)
   types/* (hoja; review.types.ts importa client.types.ts — dirección hacia abajo, correcta)
```

- **Sin ciclos detectados**: `review/*` nunca importa `tools/*` ni `index.ts`; `client.ts` no importa nada de `review/`. Hecho verificado leyendo todos los imports de los archivos citados.
- **Saltos de capa**: la capa `tools` lee `process.env` directamente (`src/tools/get-review-pack.ts:61,72`; `src/tools/validate-review.ts:105,109`), rodeando la encapsulación de `Client` (que ya normaliza baseUrl y guarda el token, `src/client.ts:53-54`). Detalle en A-10.
- **Punto de entrada único de analyzers**: `pack.ts` importa sólo de `analyzers/registry.js` y `analyzers/normalize.js` (`src/review/pack.ts:19-20`); el resto se consume vía `analyzers/index.ts` (`src/review/analyzers/index.ts:9-32`). Frontera interna limpia.
- **Nota sobre el brief**: dice que el CLI tiene "subcomandos `review` y `watch`". **Falso en este worktree**: `src/cli/review-pack.ts:7-21` define sólo flags (`--owner --repo --number --head-sha --run-checks`), y el "watch" es un script Python que vive fuera del repo (referenciado en `openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:99-104` como `~/.config/tecolote/profiles/revisor-de-codigo/scripts/tecolote-watch.py`). El "lock" del watch tampoco existe aquí: dentro del repo no hay ningún mecanismo de lock (ver A-12).

---

## Hallazgos

### A-1 — La ruta de publicación segura existe pero no es alcanzable desde el servidor MCP; la alcanzable no tiene guardas
**Severidad: alta.** Hecho.

- `publishReview` implementa la gate completa: rechaza `approve` (`src/review/publish.ts:12-13,42-49`), valida, renderiza y publica **siempre el evento calculado por la gate, nunca el declarado** (`src/review/publish.ts:75-90`).
- Sin embargo, `publishReview` no la llama ningún tool: está referenciada únicamente por `src/review/publish.ts:34` y su test (`src/__tests__/review-publish.test.ts:8`). Las 18 tools registradas (`src/index.ts:153-262`) no incluyen ninguna que publique vía esta gate. Lo mismo aplica a `createReviewCache` (solo `src/__tests__/review-cache.test.ts`) y al renderer (el body sellado sólo llega a Gitea si el agente lo copia a mano en `submit_review`).
- La tool que sí publica es `submit_review`, cuyo enum de entrada incluye `approve` (`src/types/tools/submit-review.types.ts:45`; `src/tools/submit-review.ts:7-11`) y lo mapea directo a `APPROVED` (`src/client.ts:370-374`). Nada en esa ruta invoca `validateReview` ni `computeVerdict`.
- Esto contradice la narrativa del producto: "a pure verdict gate that never approves" (`README.md:26,45,325`), "tecolote's ceiling is `comment` / `request_changes`" (`AGENTS.md:64`), y la spec de publicación (`openspec/specs/review-verdict/spec.md:183-200`: "The published `event` SHALL equal the deterministic gate's event... an `approve` event SHALL be rejected by the review flow"). El spec es ambiguo ("the publication flow" podría referirse sólo a `publishReview`), pero arquitectónicamente el servidor expone la vía sin guarda y esconde la vía con guarda.

**Impacto**: el invariant de seguridad humana más publicitado del producto es una convención de biblioteca, no una restricción del sistema. Un agente MCP que llame `submit_review({event:"approve"})` publica una aprobación sin que nada en tecolote lo impida o lo registre como excepción. Además, el sello, el render determinista y la caché —documentados como el flujo central (README.md:346-353)— jamás salen por la superficie MCP.

**Propuesta**: ver P-1.

### A-2 — `validate_review` con `worktree_path` no liga la evidencia al head real
**Severidad: alta.** Hecho (arquitectura de confianza; el aspecto criptográfico es de otra auditoría).

- Cuando se pasa `worktree_path`, la validación corre con **solo** `headDir`, `author`, `publisher` (`src/tools/validate-review.ts:84-88`): ni `expectedHeadSha` ni `expectedPackHash`.
- Las opciones existen y se aplican cuando se dan (`src/review/validate.ts:402-413`), y la ruta automática (sin `worktree_path`) sí pasa `expectedHeadSha` (`src/tools/validate-review.ts:111-116`). Es decir, el contrato "evidencia verificada contra el head" sólo se cumple en la rama donde tecolote elige el head; en la rama `worktree_path` el "head" es cualquier directorio local que el cliente declare.
- Agravante menor en la misma tool: `extractPrSummary(pr)` (`src/tools/validate-review.ts:100`) está **fuera** del try que empieza en la línea 107 — un PR sin `head.sha` produce una excepción que nunca pasa por `asToolError` (comparar con `src/tools/get-review-pack.ts:34-39`, que sí la envuelve). Y `withWorktree` se llama sin `prNumber` (`src/tools/validate-review.ts:108-110`), perdiendo el fallback `refs/pull/<n>/head` que `get_review_pack` sí usa (`src/review/worktree.ts:119-129`).

**Impacto**: un Review JSON con `head_sha`/`pack_hash` arbitrarios puede salir `valid: true` del propio validador siempre que el directorio local coincida con las citas. El valor de `validate_review` como frontera determinista depende de la disciplina del llamador, no del código.

**Propuesta**: en la rama `worktree_path`, exigir `head_sha` (input) y contrastarlo contra el `head_sha` declarado del Review; idealmente pedir también `pack_hash` o firmar el pack en el directorio. Envolver `extractPrSummary` y pasar `prNumber`. Esfuerzo S.

### A-3 — `pack_hash` no es función exclusiva de `(head_sha, policy)`: absorbe CI y stdout de `openspec`
**Severidad: media.** Hecho el mecanismo; hipótesis la varianza entre máquinas.

- El payload canónico incluye `ci`, `coverage`, `diagnostics` y toda la evidencia `specs` (`src/types/review.types.ts:281-298`; `src/review/pack.ts:234-250`); `canonicalizePayload` sólo excluye `symbols` y normaliza tiempos relativos + orden de `openspec list` (`src/review/pack.ts:101-113`; `src/review/specs.ts:189-194`).
- Consecuencia 1: el mismo `head_sha` antes y después de que CI pase de `pending` a `success` produce `pack_hash` distinto (`src/review/ci.ts:59-63` mete el estado en el pack). Consecuencia 2 (hipótesis): la salida de `openspec validate/list` entra cruda al hash; distinta versión del CLI u otra máquina pueden variar bytes (p. ej. banners de versión, formato) y romper la reproducibilidad cross-machine. Lo verificable aquí: `MAX_OUTPUT_CHARS` permite hasta 100k chars de stdout al hash (`src/review/specs.ts:21,36-41`).
- La spec afirma: "Two builds of the same `head_sha`, `pack_version` and policy content SHALL produce byte-identical canonical JSON and the same `pack_hash`" (`openspec/specs/review-pack/spec.md:50`). **El código y el spec se contradicen**: el hash también cubre CI (y evidencia de comandos). Que CI invalide el pack es defendible como diseño (hechos congelados al momento de la llamada), pero el spec, tal como está escrito, promete algo que el código no garantiza.

**Impacto**: contratos de cache/verificación que asumen estabilidad de `pack_hash` por head fallan silenciosamente al cambiar CI o entorno. La clave de caché incluye `pack_hash` (`README.md:352`), así que la invalidación por CI es intencional-implícita, pero indocumentada en el spec.

**Propuesta**: decidir de forma explícita (a) spec: hash cubre CI/evidencia, o (b) código: excluir `ci`/evidencia de comandos del hash y moverlas a metadata no hasheada. Actualizar `spec.md:48-64` y README en consecuencia. Esfuerzo S (texto) / M (código).

### A-4 — Drift README-vs-código: "inline comments no solapados" no existe
**Severidad: media.** Hecho.

- `renderReview` emite un inline comment por finding blocker/important sin dedupe ni chequeo de solapamiento (`src/review/render.ts:182-188`).
- El test lo confirma: dos findings en `b.ts:1` producen dos comments anclados a la misma línea (`src/__tests__/review-render.test.ts:78-82`).
- `README.md:348` ("plus non-overlapping inline comments") y `README.md:321` (diagrama: "non-overlapping inline comments for blocker/important") afirman lo contrario. La spec de renderer no exige no-solapamiento (`openspec/specs/review-verdict/spec.md:129`), así que es drift de documentación, no de spec — pero con efecto real: al publicar vía `publishReview` (`src/review/publish.ts:84-88`), dos findings en la misma ancla crean hilos duplicados en Gitea.

**Propuesta**: agrupar findings por `(path, line)` en el renderer (cuerpos concatenados en orden canónico) o corregir README. Esfuerzo S.

### A-5 — Rutas de error que se saltan el contrato `ok()/asToolError()`
**Severidad: media.** Hecho.

- `createPr` y `updatePr` lanzan `ValidationError` **fuera** del try/catch: `src/tools/create-pr.ts:13-20` (try empieza en 22), `src/tools/update-pr.ts:25-27` (try en 29), y también `inlineComment` (`src/tools/inline-comment.ts:15-20`, try en 22).
- `index.ts` no captura el resultado del handler: `return tool.handler(client, parsedArgs)` (`src/index.ts:327`) — la promesa rechazada escapa a la capa del SDK. El error no pasa por `asToolError` (`src/tools/tool-error.ts:10-27`), violando la regla dura del repo ("always `ok(text)` and `asToolError(...)`", `openspec/config.yaml:22`).
- Mitigante parcial: en `create_pr`/`update_pr`/`inline_comment` esos throws son casi-camino-muerto porque Zod ya valida en `src/index.ts:321` (`createPrInputSchema` exige `title/head/base` con `min(1)`, `src/types/tools/create-pr.types.ts:11-16`). **Pero** el caso de `validate-review.ts:100` (A-2) sí es alcanzable con una respuesta malformada de Gitea. Hipótesis sobre el efecto exacto en el cliente MCP (JSON-RPC internal error vs crash): no lo ejecuté; el hecho verificable es que el mensaje pierde el formato de TypedError y la marca `isError`.

**Propuesta**: mover los throws dentro del try, y/o capturar el handler en `index.ts:327` (`try { return await tool.handler(...) } catch (e) { return asToolError(e) }`). Esfuerzo S, riesgo bajo.

### A-6 — `list_review_comments` sin `review_id`: N+1 sin tope de concurrencia y sin paginación
**Severidad: media.** Hecho (el truncado silencioso es hipótesis sobre el límite exacto de Gitea).

- Sin `review_id`, el cliente pide `GET /pulls/{n}/reviews` **sin parámetro de paginación** (`src/client.ts:235`) y luego hace `Promise.all` de un GET por review con comentarios (`src/client.ts:238-245`) — fan-out ilimitado, cada petición con hasta 3 intentos y backoff (`src/client.ts:112-144`).
- Ningún `limit`/`page` se pasa a `/reviews`; si Gitea devuelve su página por defecto (hipótesis: 50, consistente con `MAX_LIMIT = 50` documentado en `src/pagination.ts:5-10`), los hilos de reviews posteriores a esa página son **invisibles sin señal de error**. La spec de la tool dice "SHALL return the comments of every review" (`openspec/specs/review-threads/spec.md:9`) — el código no garantiza "every" en PRs con muchas reviews.

**Propuesta**: pasar `?limit=` y recorrer páginas de `/reviews`; acotar el fan-out (lote de N). Esfuerzo M. Archivos: `src/client.ts:221-248`, `src/tools/list-review-comments.ts`.

### A-7 — Duplicación de dos parsers YAML artesanales (~700 líneas combinadas)
**Severidad: media (complejidad/mantenibilidad).** Hecho.

- `src/review/policy.ts:39-374`: parser YAML de subconjunto para `.tecolote.yaml` (comentarios, flow collections, quoting, indentación).
- `src/review/analyzers/eslint.ts:243-618`: segunda heurística YAML "key-aware" (misma fauna: `stripYamlComments`, `skipQuotedYaml`, `findBalancedEnd`, `splitFlowItems` — comparar con `stripComment`/`splitTopLevel`/`findKeyColon`/`parseDoubleQuoted` en `policy.ts:39-151`).
- La decisión de no depender de un parser YAML runtime es deliberada y documentada (`src/review/policy.ts:17-21`; `src/review/analyzers/eslint.ts:636-639`), y eso está bien. Lo que no parece deliberado es **tener dos implementaciones separadas** de las mismas primitivas de lexing; divergen en detalles (p. ej. `parseDoubleQuoted` de policy maneja `\\n`; `skipQuotedYaml` de eslint maneja escapes con otra semántica). Ambas son código crítico (una gatea checks, otra decide si ejecutar ESLint sobre código del PR); un bug de lexing en una no se corrige en la otra.

**Propuesta**: extraer un módulo `yaml-subset/lex` compartido (comentarios/quotes/flow-split/indentación) con las dos políticas encima. Esfuerzo M, riesgo medio — protegerlo con los tests existentes (`review-policy.test.ts`, `review-analyzers-eslint.test.ts`, `review-analyzers-policy-check.test.ts`) antes de tocar nada.

### A-8 — Registro doble de tools en `index.ts`: dos estructuras paralelas que pueden divergir
**Severidad: baja/media.** Hecho.

- `toolRegistrations` (`src/index.ts:153-262`) lista nombre+descripción+JSON schema+handler; `inputSchemasByName` (`src/index.ts:264-283`) vuelve a listar nombre→zodSchema. Añadir una tool exige editar **ambas**.
- Si falta la entrada en `inputSchemasByName`, el lookup en `src/index.ts:318` devuelve `undefined` y `inputSchema.parse(...)` (línea 321) lanza `TypeError: Cannot read properties of undefined`, capturado por el catch de 322-325 y reportado como `ValidationError` con mensaje críptico — degradación silenciosa de un error de programación a un error de "input del usuario".
- Los tests pínean el contrato (18 tools exactas, `src/__tests__/index.test.ts:6-25,80-86`), lo que mitiga el drift, pero el patrón invita al error.

**Propuesta**: una sola estructura con `{name, description, zodSchema, handler}` y derivar el JSON schema con `zodToJsonSchema` en el arranque; validar en boot que cada tool tenga schema. Esfuerzo S.

### A-9 — Cursor decodificado dos veces (client y tool)
**Severidad: baja.** Hecho.

- `client.listPRs` decodifica el cursor vía `resolvePagination` (`src/client.ts:272-277`, usado en 284) y `listPrs` **vuelve a decodificar el mismo cursor** para calcular `next_cursor` (`src/tools/list-prs.ts:26-27`). El acoplamiento funciona porque ambas usan `decode` (`src/pagination.ts:22-50`), pero el tool reconstruye el estado de paginación del cliente en vez de recibirlo; un cambio en la semántica del cursor (p. ej. limit por defecto) rompe la consistencia `items.length === limit` de `src/tools/list-prs.ts:27`.

**Propuesta**: que `listPRs` del cliente devuelva `{items, page, limit}` o que el tool reciba el cursor resuelto. Esfuerzo S.

### A-10 — Inconsistencias de frontera en la capa tools
**Severidad: baja (cada una); el patrón es media.** Hechos.

- `get_review_pack` prefiere `client.getBaseUrl()` con fallback a env (`src/tools/get-review-pack.ts:58-61`), pero `validate_review` usa `process.env.GITEA_BASE_URL ?? ''` directo (`src/tools/validate-review.ts:105`): un `Client` construido con `options.baseUrl` (como hacen los tests, `src/client.ts:42-44`) produce en `validate_review` un source relativo inválido. Lo mismo con el token: ambos tools leen `process.env.GITEA_TOKEN` (`get-review-pack.ts:72`, `validate-review.ts:109`) en vez del token del cliente.
- La interfaz estrecha `ReviewPackClient` existe (`src/types/review.types.ts:355-361`) y el CLI la usa (`src/cli/review-pack.ts:123`), pero los tools tipan el parámetro como `Client` concreto (`src/tools/get-review-pack.ts:1`, `validate-review.ts:1`), cerrando el seam de test que la interfaz abre.
- Mapeo de eventos duplicado: `eventToEnum` en `src/tools/submit-review.ts:7-11` y `eventMap` en `src/client.ts:370-374` codifican la misma tabla dos veces.
- `SubmitReviewOptions.body` se documenta como "required for request_changes" (`src/types/client.types.ts:52-53`) pero nada lo exige (ni el schema `submit-review.types.ts:48` ni `client.submitReview`, `src/client.ts:380-382`).

**Propuesta**: homologar los dos tools de review al patrón del CLI (interfaz estrecha + baseUrl/token del cliente); un solo mapa de eventos en `client.types.ts`. Esfuerzo S.

### A-11 — Contrato de pack con campos muertos: `generated_at`/`worktree_path` nadie los puebla
**Severidad: baja.** Hecho.

- El tipo los declara (`src/types/review.types.ts:305-307`), `buildCanonicalPayload` los excluye (`src/review/pack.ts:121-129`), el spec los contempla ("WHEN the builder records `generated_at` or a worktree path", `openspec/specs/review-pack/spec.md:39-42`) y el README los menciona (`README.md:331`) — pero ningún código de producción los asigna: `assembleReviewPack` no los setea (`src/review/pack.ts:234-254`) y el test espera su ausencia (`src/__tests__/review-build.test.ts:112-113`). El "cuando el builder registra X" del spec describe un caso que no ocurre. Contrato documentado ≠ comportamiento del producto.

**Propuesta**: poblarlos (útiles para debugging del pack) o eliminarlos del tipo y corregir spec/README. Esfuerzo S.

### A-12 — El estado/concurrencia del ciclo "watch" vive fuera del repo
**Severidad: informativa (no es defecto del código, es delimitación de sistema).** Hecho.

- Dentro del repo no hay lock, ni estado entre llamadas, ni watcher: el servidor es stateless (un `Client` compartido, `src/index.ts:297,327`), los worktrees son `mkdtemp` únicos con cleanup garantizado en `finally` (`src/review/worktree.ts:95,169-179`), y la única estructura con estado es la caché (Map por proceso, sin TTL/evicción, `src/review/cache.ts:30-61`) que el servidor no usa. Dos `get_review_pack` concurrentes son seguros (directorios distintos) aunque caros (ver P-6).
- El "watch por head.sha, lock, idempotencia" que pide el brief es el bot externo (`tecolote-watch.py`, estado `packs/<owner>__<repo>__<N>__<sha10>.json` + `state.json`, documentado en `openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:99-121`). **No pude revisarlo: no está en este worktree.** La idempotencia visible del lado del repo: `resolve/unresolve` devuelven el estado pedido sin verificar el previo (`src/tools/resolve-comment.ts:18-22`), y la publicación vía `submit_review` no es idempotente (re-submit duplica la review) — el bot externo es quien evita re-publicar.

---

## Frontera determinista vs LLM (dimensión 2, evaluada en su lugar)

**Dónde vive el no-determinismo (por diseño, bien etiquetado):** los `findings` (contenido/severidad/categoría), y el prose `summary/verification/architecture/no_revisado` (`src/types/review.types.ts:533-545`). El renderer los acepta con defaults deterministas (`src/review/render.ts:49-58,161-177`).

**Dónde el sistema neutraliza al LLM (verificado):**
- El `verdict` declarado en el Review JSON **se descarta**: el validador lo recalcula con la gate pura (`src/review/validate.ts:463`, `src/review/gate.ts:21-64`) y `publishReview` publica el evento de la gate (`src/review/publish.ts:75-76`).
- Blockers `agent` sin evidencia válida → degradados a `important` con registro (`src/review/validate.ts:314-337`); blockers tool/policy/spec/ci exigen `rule_id` + evidencia verificada o **falla la validación completa** (`src/review/validate.ts:343-372`).
- Evidencia verificada contra el head: path seguro sin `..`/absoluto (`src/review/validate.ts:150-163`), symlink-escape (`:232-251`), bounds de línea (`:257-272`), quote con colapso de espacios (`:274-282`), `content_sha256` del archivo completo (`:284-291`).
- El render es función pura del review + opción `sealBaseUrl` (`src/review/render.ts:107-113,153-190`); el entorno (`TECOLOTE_SEAL_BASE_URL`) se resuelve sólo en el publicador (`src/review/publish.ts:72`), manteniendo el renderer libre de entorno — el spec lo exige y se cumple (`openspec/specs/review-verdict/spec.md:241-254`).
- El sello deriva del veredicto validado, con assets tipados en enum cerrado (`src/review/render.ts:116-129`; `src/types/review.types.ts:620-630`).

**Fugas de no-determinismo identificadas:** A-2 (el "head" puede no ser el head), A-3 (hash sensible a entorno/CI). Fuera de eso, la frontera está bien construida.

## Contratos de las 18 tools (dimensión 3)

Verificado: schemas Zod compartidos por composición desde `src/types/pr.types.ts:4-48` (nunca redefinidos por tool — cumplido en todos los `*.types.ts` leídos); `zodToJsonSchema($refStrategy: 'none')` uniforme; validación de entrada centralizada en `src/index.ts:318-325` con `ValidationError` legible; salidas JSON stringificadas con coercion defensiva (`String(x ?? '')`, p. ej. `src/tools/get-pr.ts:16-25`); `ok/asToolError` en todas las tools; ancla de comentarios validada **antes** del round trip con mensaje que nombra el comentario ofensivo (`src/types/tools/submit-review.types.ts:27-42` — evita el 422 opaco de Gitea 28.4 documentado en `README.md:232-235`); quirks de Gitea preservados (`statuses: null`→`no_checks` en `src/review/ci.ts:53-57`; `position: 0`→`null` en `src/tools/list-review-comments.ts:25`; 204 sin parseo JSON en `src/client.ts:196-202`). Inconsistencias encontradas: A-5, A-9, A-10.

## Errores y degradación (dimensión 5)

Verificado que **se propaga con contexto, no se traga**: CI→`ci.state: unavailable` con status/kind/mensaje (`src/review/ci.ts:67-88`); openspec ausente→`specs.status: unavailable` con razón (`src/review/specs.ts:239-248,331-361`); symbols→`unavailable` con razón y presupuesto (`src/review/symbols.ts:343-356,402-403`); adapters→`unavailable|timed_out|skipped` con razón, un fallo no rompe el pack (`src/review/analyzers/registry.ts:76-99`); policy inválida→`status: invalid` + error + defaults seguros (`src/review/policy.ts:497-513`). HTTP→tipos legibles con el matiz 403≠401 bien resuelto (`src/client.ts:152-178`). Únicas excepciones al patrón: A-5. Detalle menor: en `buildSpecsSection`, si `validate` corre pero `list` es unavailable, el estado agregado es `ran` (`src/review/specs.ts:402-405`) — la pérdida parcial no es distinguible del todo-bien.

## Drift specs ↔ código (dimensión 6)

| Afirmación | Fuente | Realidad |
|---|---|---|
| Hash estable para mismo head+policy | `openspec/specs/review-pack/spec.md:50` | Incluye CI + evidencia openspec (A-3) |
| Inline comments no solapados | `README.md:321,348` | Sin dedupe (A-4) |
| Gate nunca aprueba la publicación | `README.md:26,45`; `AGENTS.md:64` | Sólo en `publishReview`, no en la tool que publica (A-1) |
| Builder registra `generated_at`/worktree_path | `spec.md:39-42`, `README.md:331` | Nunca poblados (A-11) |
| `list_review_comments` devuelve "every review" | `openspec/specs/review-threads/spec.md:9` | Sin paginación en `/reviews` (A-6) |
| Brief: "CLI con subcomandos review/watch" | `brief.md:3` | CLI sin subcomandos; watch es externo (ver mapa) |

Lo demás del corpus openspec (pr-management, submit-review, review-threads, commit-status, update-pr, review-verdict) **coincide** con el código en los puntos que verifiqué (enums, payloads, wrappers deprecados, semántica de comentarios, validaciones de entrada).

---

## Lo que está bien (no romper)

1. **La pureza de la tríada gate/validate/render.** `computeVerdict` sin I/O ni mutación (`src/review/gate.ts:21-64`); `assembleReviewPack` pura separada del orquestador con worktree (`src/review/pack.ts:210-254` vs `:301-347`); `renderReview` determinista byte a byte (test: `review-render.test.ts:52-65`). Un refactor que meta I/O o entorno en estas funciones destruye el valor central.
2. **El aislamiento del worktree.** `withWorktree` con cleanup en `finally` (`src/review/worktree.ts:169-179`), token por `http.extraHeader` en env, nunca en URL/`.git/config` (`worktree.ts:31-41,100`), redacción de token en errores (`worktree.ts:13-19`), fallback de fetch del SHA (`worktree.ts:103-134`).
3. **La degradación con razón** (lista arriba): cada fallo parcial queda registrado en el pack en vez de tumbarlo. Es un contrato del producto, no un detalle.
4. **El runner de analizadores.** Sin shell, kill del process-group completo con SIGKILL (`src/review/analyzers/exec.ts:125-144`), env sanitizado offline (`:34-51`), truncado determinista (`:53-75`). La allowlist de policy-check con rechazo de package managers, flags que cargan código y configs ejecutables (`src/review/analyzers/policy-check.ts:31-201`) es una frontera pensada, no un parche.
5. **Orden canónico en todo el pipeline** (hash, truncado, dedupe, render) por código UTF-16 sin locale: `src/review/canonical.ts:10-23`, `pack.ts:139-141`, `analyzers/normalize.ts:284-297`, `render.ts:23-31`. La reproducibilidad byte-a-byte depende de esto; cualquier `.sort()` default o `localeCompare` lo rompe.
6. **La semántica de dos clases de comentario** (timeline vs anclada) como identidad del producto, con spec, README y código alineados (`README.md:167-241`; `src/client.ts:359-364` vs `369-402`; `src/tools/resolve-comment.ts:5-11`).
7. **Los quirks de Gitea 28.4 documentados en código** (cita arriba) — conocimiento empírico caro de recuperar si alguien "limpia" esos casos.
8. **Contratos píneados por tests**: las 18 tools exactas (`src/__tests__/index.test.ts:6-25`), 48 archivos de test (contados: 48, coincide con `README.md:443`).
9. **`ok/asToolError` como único camino de error** — roto sólo en los puntos de A-5; el patrón en sí es correcto y vale la pena endurecer, no reemplazar.

---

## Propuestas priorizadas

| # | Propuesta | Impacto | Esfuerzo | Riesgo | Archivos |
|---|---|---|---|---|---|
| P-1 | Cerrar A-1: decidir y ejecutar la política de publicación. Opción A: nueva tool `publish_review` que envuelva `publishReview` (gate obligatoria, sin `approve`). Opción B: mantener `submit_review` como escape humano explícito y documentar que la gate es la vía del bot. Hoy el peor estado es el actual: la vía segura existe y no se usa | Alto | S (A) / M (B) | Medio (rompe flujos que usan `approve`; es decisión de producto, no técnica) | nuevo `src/tools/publish-review.ts`, `src/index.ts`, `src/types/tools/*`, tests de conteo |
| P-2 | Cerrar A-2: exigir/contrastar `head_sha` (y a poder `pack_hash`) en la rama `worktree_path`; envolver `extractPrSummary`; pasar `prNumber` a `withWorktree` | Alto | S | Bajo | `src/tools/validate-review.ts` |
| P-3 | Cerrar A-3: decidir qué cubre `pack_hash` (spec text vs excluir CI/evidencia del hash) y alinear spec+README | Medio-alto | S (texto) / M (código) | Medio (invalida packs-cacheados si se excluye CI) | `openspec/specs/review-pack/spec.md`, `README.md`, quizá `src/review/pack.ts:101-113` |
| P-4 | Cerrar A-4: merge de inline comments por `(path,line)` en el renderer (o corregir README) | Medio | S | Bajo | `src/review/render.ts`, `README.md:321,348` |
| P-5 | Cerrar A-5: try/catch del handler en `index.ts` + mover throws dentro del try en las 3 tools | Medio | S | Bajo | `src/index.ts`, `src/tools/{create-pr,update-pr,inline-comment,validate-review}.ts` |
| P-6 | Cerrar A-6: paginar `/reviews` y acotar fan-out en `listReviewComments`; de paso evaluar `git clone --filter=blob:none` en `worktree.ts:101` (dos clones completos por ciclo pack+validate son el costo runtime dominante) | Medio | M | Medio (cambios en contrato de cliente) | `src/client.ts:221-248`, `src/review/worktree.ts:101` |
| P-7 | Cerrar A-7: extraer las primitivas de lexing YAML compartidas entre `policy.ts` y `eslint.ts` | Medio (mantenibilidad de código crítico) | M | Medio | nuevo `src/review/yaml-subset/*`, `src/review/policy.ts`, `src/review/analyzers/eslint.ts` |
| P-8 | Cerrar A-8: registro único de tools con zodSchema derivando JSON schema; validación en boot | Bajo-medio | S | Bajo | `src/index.ts`, `src/types/tools/*` |
| P-9 | Cerrar A-10: homologar `validate-review` al patrón de `get-review-pack`/CLI (interfaz `ReviewPackClient`, baseUrl/token del cliente, un solo mapa de eventos) | Bajo-medio | S | Bajo | `src/tools/validate-review.ts`, `src/tools/get-review-pack.ts`, `src/types/client.types.ts` |
| P-10 | Cerrar A-11: poblar `generated_at`/`worktree_path` (útiles para depurar packs) o eliminarlos del contrato y corregir spec/README | Bajo | S | Bajo | `src/review/pack.ts`, `src/types/review.types.ts`, `openspec/specs/review-pack/spec.md:39-42` |

Orden sugerido de ejecución: P-1 y P-2 primero (son los que cambian garantías del sistema), luego P-3/P-4 (verdad contractual), después los S de higiene (P-5, P-8, P-9, P-10) y por último los M (P-6, P-7).

---

## Lo que no revisé y por qué

- **Ejecución runtime**: no corrí `pnpm test/typecheck/build`, ni probes stdio, ni E2E contra Gitea (regla read-only del brief). Todo lo afirmado sobre comportamiento en runtime está marcado como hipótesis donde aplica (p. ej. el efecto exacto de una promesa rechazada en el handler MCP, el límite de página por defecto de Gitea en `/reviews`).
- **El bot watch externo** (`tecolote-watch.py`, `review_artifact.py`, skills del perfil Hermes): fuera de este worktree; sólo leí las referencias en `openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:97-121`. Por eso la dimensión "estado/concurrencia del watch" se contestó parcialmente (A-12).
- **Seguridad** (parsers YAML como superficie de ataque, sanitización de env, permisos del worktree): el brief dice que hay auditoría aparte; sólo evalué complejidad/duplicación (A-7).
- **`evals/eval-review.py` y `test_eval_review.py`** (scorer Python): leí `eval_tools.mjs` y `review_prompt.md` para entender la frontera LLM, no audit é la lógica de scoring.
- **`out/`, `patches/`, `reports/spike-codegraph-2026-12-15.md`, assets SVG**: artefactos no-fuente, fuera de alcance arquitectónico.
- **`README.es.md`**: asumí (hipótesis razonable, no verificada línea a línea) que es espejo del README en inglés; cité sólo el inglés.
- **Versiones/formatos de salida reales de `openspec` CLI y `codegraph`**: no ejecuté binarios; la varianza de `pack_hash` entre máquinas (A-3) es inferencia del mecanismo de hash, no medida.