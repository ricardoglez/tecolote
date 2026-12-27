# Revisión de arquitectura de tecolote

## Resumen ejecutivo

- La dirección general de dependencias es sana: `tools` depende de `Client` y de `review`; `review/pack` depende de infraestructura especializada. No encontré ciclos runtime en los imports revisados.
- El principal problema es que el flujo determinista **no está conectado de extremo a extremo** a la superficie pública: `submit_review` publica directamente, sin pasar por validación, renderer ni `publishReview`.
- La cadena `ReviewPack → Review` no cierra: el pack no contiene el contenido necesario para generar evidencia y el validador no recomputa ni contrasta realmente `pack_hash` o los diagnósticos de origen.
- La gate sólo ve findings aportados por el revisor. CI pendiente/fallida, OpenSpec no validado, timeouts y truncado pueden terminar en `looks_good`; el veredicto final sigue dependiendo del modelo.
- Hay riesgos concretos de contrato: las tools inline devuelven un **review id como si fuera comment id**, y el cliente reintenta mutaciones con posible duplicación de efectos.
- `pack_hash` tiene semántica contradictoria: cambia con CI mutable aunque el spec prometa estabilidad por head, pero puede no cambiar cuando cambia una política inválida.
- `review`, `watch`, locks y `pack-error` no están en este snapshot; el watch pertenece a un perfil externo. Aquí sólo existe una caché `Map` sin integración productiva.
- Revisión estática: no ejecuté tests, build, analyzers ni Gitea en vivo, conforme al modo read-only.

## Mapa de capas comprobado

```text
index.ts / cli/review-pack.ts
  ├──> tools/*
  │     ├──> Client ──> errors / pagination / HTTP
  │     └──> review/{pack,validate}
  └──> review/{pack,ci}

review/pack
  └──> worktree / diff / specs / policy / symbols / canonical / analyzers

review/publish
  ├──> review/validate ──> review/gate
  └──> review/render

review/cache: primitiva aislada, sin orquestador productivo en src/
```

La dirección real es `tools → Client`, no `Client → tools`. Las dependencias principales se observan en `src/tools/get-review-pack.ts:1-10`, `src/review/pack.ts:19-27` y `src/review/publish.ts:1-10`. No encontré imports de `review` hacia `tools` ni de `Client` hacia `review`.

---

## Hallazgos

### A-1 — La publicación pública elude el pipeline determinista

**Severidad: alta.**

**Hechos y evidencia.**

- `validate_review` devuelve validación, findings, evidencia y veredicto, pero **no devuelve Markdown ni inline comments renderizados**: `src/tools/validate-review.ts:46-59`.
- `submit_review` envía directamente el `body`, `comments`, `event` y `commit_id` recibidos del llamador: `src/tools/submit-review.ts:20-54`.
- La ruta segura sí existe: `publishReview` valida, renderiza y publica el evento calculado en `src/review/publish.ts:51-90`. Sin embargo, no está registrada entre las tools de `src/index.ts:153-262`; la búsqueda de imports productivos sólo encontró su uso en tests (`src/__tests__/review-publish.test.ts:8`).
- El paquete sólo expone los binarios MCP y `tecolote-review-pack`, no un comando `review` que orqueste el flujo: `package.json:31-45`.
- La compatibilidad de `approve` en la tool genérica fue una decisión deliberada, no un descuido: `openspec/changes/archive/2026-12-16-deterministic-review/design.md:121-125`.

**Impacto arquitectónico.** Las secciones fijas, el sello, el evento de la gate y la regla “nunca approve” son garantías de una biblioteca interna, no del camino MCP efectivamente expuesto. Un agente puede llamar `submit_review` con prosa arbitraria o `approve` sin tocar `validateReview`/`publishReview`. El flujo determinista es, por tanto, una convención del agente externo.

**Propuesta.** Añadir una operación de aplicación `review`/`publish_validated_review` que ejecute pack → validación → render → publicación. Mantener `submit_review` como API de bajo nivel por compatibilidad, pero documentar explícitamente que no atraviesa la gate.

---

### A-2 — La cadena `ReviewPack → Review` carece de materia prima y de anclaje confiable

**Severidad: alta.**

**Hechos y evidencia.**

1. **El pack no basta para producir la evidencia exigida.**
   - `DiffHunk` y `ChangedFile` contienen metadatos y rangos, pero no contenido de líneas ni hash del archivo: `src/types/review.types.ts:115-136`.
   - `Review` exige para cada evidencia `quote` y `content_sha256` del archivo completo: `src/types/review.types.ts:491-500`.
   - El worktree se elimina antes de devolver el pack: `src/review/worktree.ts:169-178`.
   - `get_pr_diff` sólo devuelve el diff textual (`src/tools/get-pr-diff.ts:11-14`), que no permite calcular el hash de un archivo completo en el caso general. No existe una tool `get_head_file` entre las 18 registradas.

   Por tanto, un cliente que siga el diseño “LLM consume SÓLO el pack” (`openspec/changes/archive/2026-12-16-deterministic-review/design.md:54-56`) no puede generar toda la evidencia sin salir del contrato MCP.

2. **`pack_hash` no se verifica en el camino real.**
   - El validador sólo lo contrasta cuando recibe `expectedPackHash`: `src/review/validate.ts:408-413`.
   - La tool normal pasa `expectedHeadSha`, pero no `expectedPackHash`: `src/tools/validate-review.ts:108-116`.
   - Con `worktree_path`, no pasa ni head ni pack esperados: `src/tools/validate-review.ts:78-88`.
   - El helper de evaluación asigna `expectedPackHash` desde el propio `review.pack_hash`, comparación que siempre es tautológica: `evals/eval_tools.mjs:137-139`.

3. **El origen tool-backed tampoco está ligado al pack.**
   - Para un blocker `tool|policy|spec|ci` sólo se exige un `rule_id` no vacío y una evidencia válida: `src/review/validate.ts:343-371`.
   - `Finding` no conserva el `fingerprint` del `Diagnostic` que supuestamente lo originó: `src/types/review.types.ts:502-516`.

**Impacto arquitectónico.** Un `pack_hash` arbitrario y un origen `tool` con cualquier `rule_id` pueden pasar validación. La cita prueba que un texto existe en el head, no que el finding provenga del pack o de un analizador. Además, el eval no cubre esa vinculación.

**Propuesta.** Introducir un artefacto de revisión confiable que incluya pack canónico, head esperado, hashes de archivos y acceso acotado a contenido del head. Recomputar `pack_hash` durante validación y exigir `diagnostic_fingerprint` para findings tool-backed. Esta modificación cambia el contrato y conviene versionarla como Review schema v2.

---

### A-3 — La gate ignora CI, specs, cobertura y truncado

**Severidad: alta.**

**Hechos y evidencia.**

- Los analyzers producen `coverage` y `diagnostics`, pero no findings deterministas: `src/review/analyzers/registry.ts:89-107`.
- Después de validar evidencia, el veredicto se calcula únicamente desde los findings entregados: `src/review/validate.ts:443-479`.
- `computeVerdict` no recibe el pack y devuelve `looks_good` cuando no hay blockers ni important: `src/review/gate.ts:46-64`.
- El spec canónico también prescribe que una review vacía sea `looks_good`, sin condicionarla a la salud del pack: `openspec/specs/review-verdict/spec.md:102-112`.
- El rollout archivado registró un caso con CI `pending` y `looks_good`, y ocho packs con `openspec` unavailable sin bloquear la revisión: `openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:122-123`. Es evidencia histórica leída, no una ejecución reproducida aquí.

**Impacto arquitectónico.** CI `failure`, `pending`, `no_checks` o `unavailable`; una validación OpenSpec con exit no cero; política inválida; analyzers timed out; y `limits.truncated: true` no tienen efecto automático sobre el veredicto. El modelo decide si esos hechos se convierten en findings y con qué severidad. “Determinista” describe la función final, pero no el resultado completo.

**Propuesta.** Generar findings de salud de forma determinista y pasar un contexto de completitud a la gate. Como mínimo, una revisión incompleta no debería sellarse `looks_good`: debería ser `looks_good_with_notes` o un estado explícito `incomplete`. Los fallos CI/spec que deban bloquear requieren reglas versionadas y cambio del spec actual.

---

### A-4 — La evidencia no queda ligada al finding y el renderer contradice el README

**Severidad: media.**

**Hechos y evidencia.**

- El README afirma que la evidencia es obligatoria para `blocker` e `important`: `README.md:379-383`.
- En código, las reglas de evidencia obligatoria/degradación sólo afectan a blockers: `src/review/validate.ts:314-371`. Un `important` con `evidence: []` o toda inválida sigue siendo válido y se publica inline (`src/review/render.ts:182-188`).
- La verificación comprueba el path contenido en cada evidencia, pero no exige que coincida con `finding.path`, ni que `finding.start_line` esté dentro del archivo o de las líneas cambiadas: `src/review/validate.ts:194-209`, `src/review/validate.ts:274-293`.
- El README promete inline comments “non-overlapping” (`README.md:346-349`), pero el renderer hace un `.map()` por cada blocker/important, sin agrupar anchors repetidos: `src/review/render.ts:182-188`.

El spec canónico sólo impone evidencia verificada para blockers tool-backed (`openspec/specs/review-verdict/spec.md:72-87`); por tanto, **README, comportamiento y cobertura del spec no son coincidentes**.

**Impacto arquitectónico.** Una cita válida de cualquier archivo puede sostener un finding ubicado en otro path/línea. Un `important` sin respaldo genera un comentario inline, y varios findings pueden ocupar el mismo anchor, aumentando ruido o el riesgo de rechazo por Gitea.

**Propuesta.** Exigir al menos una evidencia válida para blocker/important, ligar evidencia y finding al mismo path y a un rango cambiado válido, y decidir explícitamente cómo tratar evidencias adicionales inválidas. Agrupar o fusionar comentarios por `(path,line)` o retirar la promesa de no solape del contrato.

---

### A-5 — Las tools inline confunden `review_id` con `comment_id`

**Severidad: alta.**

**Hechos y evidencia.**

- `submitReview` devuelve el objeto de `POST /pulls/{n}/reviews`; el spec identifica su `id` como **review id**: `openspec/specs/submit-review/spec.md:28-41`.
- `Client.inlineComment` llama a `submitReview` y devuelve `{ id: result.id }`: `src/client.ts:423-439`.
- El contrato de `inline_comment`, sin embargo, exige devolver el **comment ID**: `openspec/specs/pr-management/spec.md:88-100`.
- La ambigüedad también está escrita en `commentIdField`, que describe el id de comentario como algo “returned by submit_review”: `src/types/tools/comment-thread.types.ts:18-23`.
- `inline_suggestion` reutiliza exactamente ese mismo camino: `src/tools/inline-suggestion.ts:14-27`.

**Impacto arquitectónico.** El llamador puede alimentar `reply_comment`, `resolve_comment` o `unresolve_comment` con un review id donde se necesita el id del comentario anclado. Los tests actuales mockean `{id: 456}` sin atravesar la respuesta real de `submitReview`, por lo que no detectan la confusión semántica (`src/__tests__/tools/inline-comment.test.ts:18-34`).

**Propuesta.** Separar `review_id` y `comment_id` en tipos y salidas. Para las tools deprecated, obtener el comentario creado desde la respuesta o desde `listReviewComments(review_id)` y devolver su id real. Añadir una prueba de contrato E2E antes de cambiar la forma pública.

---

### A-6 — La política genérica de retries puede duplicar mutaciones

**Severidad: media.**

**Hechos y evidencia.**

- `Client.request` reintenta 429 y todos los 5xx sin distinguir método: `src/client.ts:112-146`.
- `post` utiliza ese mismo pipeline (`src/client.ts:190-193`), incluidas creación de reviews (`src/client.ts:396-399`) y respuestas en hilos (`src/client.ts:261-264`).
- La propia descripción de `reply_comment` advierte “Do not retry blindly: each call creates a new reply”: `src/types/tools/review-threads.types.ts:16-20`.
- El spec impone retries 429/5xx de forma genérica, también sin separar lecturas y escrituras: `openspec/specs/pr-management/spec.md:168-175`.

**Impacto arquitectónico.** **Hipótesis a validar contra Gitea/proxy:** si una mutación se aplica pero la respuesta termina en 5xx, el reintento puede crear otra review, respuesta, PR o comentario. La advertencia pública de no reintentar queda contradicha por un retry invisible dentro del cliente.

**Propuesta.** Reintentar lecturas y operaciones idempotentes por defecto; para mutaciones, desactivar retry en respuestas ambiguas o usar reconciliación/idempotency key si Gitea la admite. Separar la política por endpoint y corregir también el spec.

---

### A-7 — `pack_hash` es simultáneamente demasiado volátil y demasiado permisivo

**Severidad: media.**

**Hechos y evidencia.**

1. **Contradicción con la estabilidad por head.**
   - El spec promete el mismo hash para el mismo `head_sha`, `pack_version` y política: `openspec/specs/review-pack/spec.md:48-55`.
   - La tool toma CI en vivo antes de construir el pack: `src/tools/get-review-pack.ts:51-74`.
   - `ci` forma parte del payload hasheado; la canonicalización sólo excluye `symbols` y normaliza parte de `specs`: `src/review/pack.ts:101-128`, `src/review/pack.ts:234-253`.

   Por construcción, un head que pasa de CI `pending` a `success` cambia de `pack_hash` aunque head y política sean idénticos.

2. **Contradicción en sentido contrario con cambios de política.**
   - El spec exige que cambiar el contenido de la política cambie el hash: `openspec/specs/review-pack/spec.md:62-64`.
   - Una política inválida se reduce a defaults, estado y mensaje, sin conservar hash del documento original: `src/review/policy.ts:497-512`.

   Dos documentos inválidos que produzcan el mismo error efectivo pueden compartir hash.

**Impacto arquitectónico.** La clave de caché puede invalidarse por cambios externos al código o reutilizarse tras cambios de configuración que el spec considera relevantes. La identidad del “mismo pack” no está bien definida.

**Propuesta.** Especificar si `pack_hash` identifica el **source snapshot** o la **evidencia completa observada**. Si se necesitan ambas, separar `source_hash` y `evidence_hash`. En cualquier caso, incluir SHA-256 del `.tecolote.yaml` crudo y añadir pruebas pending→success y cambios de campos inválidos.

---

### A-8 — Salida inválida de analyzers se convierte en “cero diagnósticos”

**Severidad: media.**

**Hechos y evidencia.**

- El acumulador trunca stdout y añade un marcador: `src/review/analyzers/exec.ts:53-73`.
- Si ESLint devuelve JSON malformado —algo esperable si el JSON quedó truncado— `parseEslintOutput` devuelve `[]`: `src/review/analyzers/eslint.ts:124-140`.
- Después, el adapter marca cobertura `ran` con razón `changed_lines_only`, sin registrar parse failure ni exit code agregado: `src/review/analyzers/eslint.ts:827-835`. Knip y dependency-cruiser repiten el patrón de JSON inválido → lista vacía (`src/review/analyzers/knip.ts:169-177`, `src/review/analyzers/dependency-cruiser.ts:218-225`).
- Los analyzers reciben todos los archivos cambiados (`src/review/pack.ts:314-329`), mientras que el truncado sólo se aplica después a `changed_files`: `src/review/pack.ts:226-249`.

**Impacto arquitectónico.** Un analyzer roto, incompatible o truncado puede parecer una ejecución limpia. Además, `diagnostics` puede contener paths omitidos de `changed_files`, dejando evidencia sin el diff correspondiente y debilitando el límite de tamaño del pack.

**Propuesta.** Devolver un resultado de parseo explícito (`ok`, `invalid_output`, `truncated`, conteos ignorados), registrar exit codes agregados y marcar cobertura `unavailable`/degradada con razón. Filtrar diagnósticos contra los archivos finalmente conservados y declarar cualquier descarte.

---

### A-9 — Estado, watch y deduplicación no forman parte del ejecutable revisado

**Severidad: media.**

**Hechos y evidencia.**

- `createReviewCache` es un factory sobre `Map`, sin persistencia, singleflight ni lock por head: `src/review/cache.ts:30-60`.
- La búsqueda en `src` sólo encontró su consumo en `src/__tests__/review-cache.test.ts:2`, no en un flujo productivo.
- El brief menciona subcomandos `review` y `watch` (`brief.md:3`), pero `package.json:31-45` sólo declara `tecolote-mcp`, `tecolote-review-pack` y el script `review-pack`.
- El diseño archivado sitúa `tecolote-watch.py` fuera del repo, en el perfil Hermes: `openspec/changes/archive/2026-12-16-deterministic-review/proposal.md:46-47`.
- `pack-error` también pertenece a ese script externo, no a un tipo del código actual: `openspec/changes/archive/2026-12-16-deterministic-review/tasks.md:99-100`.
- Cada pack clona de nuevo (`src/review/worktree.ts:93-104`) y `validate_review` vuelve a crear otro worktree (`src/tools/validate-review.ts:108-116`).

**Impacto arquitectónico.** Dentro de este repo no hay garantía operativa de “mismo head ⇒ una generación/publicación”, ni deduplicación de trabajos concurrentes o reutilización del snapshot. El lock por `head.sha` del watch externo es **no verificable aquí**, no algo que deba darse por inexistente.

**Propuesta.** Incorporar un orquestador con lock/singleflight por `(owner,repo,number,head_sha)`, caché persistente atómica y reutilización del worktree entre pack y validación; o publicar y versionar explícitamente el componente externo como parte del sistema y revisarlo con los mismos contratos.

---

### A-10 — Las salidas MCP carecen de contrato tipado y los specs de wrappers divergen

**Severidad: media.**

**Hechos y evidencia.**

- Los resultados se serializan manualmente como JSON dentro de texto y los tipos públicos no describen el payload; por ejemplo, `SubmitReviewResult` es una interfaz vacía que extiende `McpResult`: `src/types/tools/submit-review.types.ts:53-59`. El listado MCP sólo publica `inputSchema`: `src/index.ts:304-309`.
- `approvePR` y `rejectPR` devuelven sólo `{state}`: `src/client.ts:407-417`. Sin embargo, el spec de wrappers exige devolver el review id: `openspec/specs/submit-review/spec.md:84-98`.
- Hay contradicción entre specs: `pr-management` espera estados `"approved"`/`"changes_requested"` (`openspec/specs/pr-management/spec.md:116-137`), mientras `ReviewState` y el spec `submit-review` usan `APPROVED`/`REQUEST_CHANGES` (`src/types/client.types.ts:24-30`, `openspec/specs/submit-review/spec.md:16-22`).
- Los tests de wrappers aceptan estados en minúscula (`src/__tests__/tools/approve-pr.test.ts:18-32`), por lo que no representan el enum del cliente real.
- `docs/evals.xml` sigue declarando y esperando 9 tools: `docs/evals.xml:4`, `docs/evals.xml:20-28`.

**Impacto arquitectónico.** TypeScript no protege el contrato que cruza MCP, y los consumidores no tienen una única respuesta canónica sobre ids, estados o formas de salida. Los mocks pueden quedar verdes mientras la API real expone otro shape.

**Propuesta.** Reconciliar primero los specs, después definir interfaces de payload por tool y un serializador común; añadir `structuredContent`/`outputSchema` si se decide mantener compatibilidad con el JSON textual. Actualizar los contract tests y el eval legado.

---

### A-11 — MCP y CLI duplican orquestación y ya divergen en configuración

**Severidad: media.**

**Hechos y evidencia.**

- `getReviewPack` implementa PR → head/base → CI → source → builder en `src/tools/get-review-pack.ts:25-74`.
- El CLI repite esa misma secuencia en `src/cli/review-pack.ts:130-158`.
- Las copias no son equivalentes: la tool toma el token de `process.env.GITEA_TOKEN` (`src/tools/get-review-pack.ts:65-73`), mientras el CLI propaga su dependencia `token`; y `validateReviewTool` deriva el source desde `process.env.GITEA_BASE_URL` en lugar de `client.getBaseUrl()`: `src/tools/validate-review.ts:100-116`.

**Impacto arquitectónico.** En el wiring actual de `createServer`, que también nace de esas variables, funciona. Al reutilizar `Client` con opciones explícitas, otro transporte o tests, las rutas pueden seleccionar credenciales/orígenes distintos. Cada corrección de head race, CI o source debe repetirse en varios adaptadores.

**Propuesta.** Extraer un servicio de aplicación que resuelva una vez `ReviewContext` —PR, shas, source, CI y configuración— y lo compartan MCP, CLI y validación. Los adaptadores deberían traducir entrada/salida, no contener una segunda orquestación.

---

### A-12 — Hotspots de complejidad y tipos inline contravienen las reglas del repo

**Severidad: baja.**

**Hechos y evidencia.**

- `src/review/analyzers/eslint.ts` tiene 859 líneas; sólo la inspección YAML/manual y sus helpers ocupan aproximadamente `src/review/analyzers/eslint.ts:242-618`.
- Existe otro parser YAML independiente para política en `src/review/policy.ts:39-374`. Son dos implementaciones con objetivos y gramáticas que pueden divergir.
- El ciclo preflight/dependencies/run/timeout/coverage se repite casi completo en `src/review/analyzers/knip.ts:280-385` y `src/review/analyzers/dependency-cruiser.ts:276-371`.
- La regla dura exige tipos en archivos `*.types.ts` y nunca inline: `AGENTS.md:48-52`. Sin embargo, `CliFlags` está dentro del CLI (`src/cli/review-pack.ts:23-31`), `SymbolsSectionContext` dentro de symbols (`src/review/symbols.ts:49-57`) y `CanonicalPackPayload` dentro de pack (`src/review/pack.ts:93-95`).

**Impacto arquitectónico.** La lógica de configuración y seguridad de adapters queda concentrada en archivos grandes, mientras la duplicación del ciclo de vida aumenta el riesgo de arreglar un adapter y olvidar otro. La regla de tipos no está siendo una frontera arquitectónica efectiva.

**Propuesta.** Refactor incremental: extraer inspección de configuración segura, un runner común de lifecycle y los tipos inline a módulos `*.types.ts` al tocar cada zona. Evitar una reescritura global de analyzers.

---

## Lo que está bien y no se debe romper

- **Frontera MCP de entrada centralizada.** Los argumentos se parsean antes de invocar handlers (`src/index.ts:312-328`) y los campos PR comunes se componen desde `src/types/pr.types.ts:39-53`. Mantener esta validación fuera de la lógica HTTP.
- **Gate pequeña, pura y con techo explícito.** `computeVerdict` no lee entorno ni muta findings y nunca produce `approve`: `src/review/gate.ts:21-65`. No mezclarla con red o filesystem; la falta de contexto debe resolverse aportándole datos, no volviéndola impura.
- **Renderer estable.** El orden `(path,start_line,rule_id,id)` y las secciones fijas hacen reproducible la salida para el mismo review: `src/review/render.ts:22-31`, `src/review/render.ts:153-190`. El entorno sólo entra en el publisher para el sello (`src/review/publish.ts:71-73`), no en el renderer.
- **Canonicalización deliberada.** Claves ordenadas recursivamente sin locale (`src/review/canonical.ts:9-35`) y `symbols` fuera del hash porque es heurístico (`src/review/pack.ts:93-112`). Un refactor no debería meter CodeGraph en la gate ni en `pack_hash`.
- **Worktree aislado con limpieza en éxito y error.** `withWorktree` usa `finally` y cleanup idempotente: `src/review/worktree.ts:154-178`. La deduplicación futura debe conservar aislamiento y cleanup, no cambiar al checkout del usuario.
- **Quirks de Gitea tratados de forma conservadora.** `statuses: null` o `total_count: 0` se normaliza a `no_checks`, nunca a éxito: `src/review/ci.ts:47-63`.
- **Degradación explícita en specs y política.** Los comandos OpenSpec conservan stdout/stderr/exit code (`src/review/specs.ts:228-261`) y una política inválida no tumba el pack (`src/review/policy.ts:504-550`). No convertir estos fallos en excepciones globales sin antes corregir A-3.
- **Checks opt-in y cobertura por adapter.** El registry no ejecuta binarios con `runChecks: false` y registra cada resultado: `src/review/analyzers/registry.ts:58-107`. No activar analyzers por defecto para “mejorar cobertura”.
- **Compatibilidad como decisión consciente.** Mantener `submit_review.approve` y las tools deprecated fue deliberado (`openspec/changes/archive/2026-12-16-deterministic-review/design.md:121-125`). La solución es separar API genérica de flujo v3, no romper clientes existentes.
- **Evaluación de calidad separada del validador.** El golden set y el reporte v3 miden estabilidad, evidencia y falsos positivos del modelo: `evals/eval-v3-2026-12-16.md:11-22`. No confundir esas métricas con garantías del gate ni eliminarlas al refactorizar.

## Propuestas priorizadas

| # | Propuesta | Impacto | Esfuerzo | Riesgo | Archivos principales |
|---|---|---|---|---|---|
| 1 | **Conectar el flujo real de publicación con `publishReview` y exponer el render.** Cierra A-1 sin retirar la API genérica compatible. | La gate deja de ser opcional en el flujo v3. | L | Alto: cambia superficie MCP/CLI. | `src/index.ts`, `src/tools/validate-review.ts`, `src/review/publish.ts`, `src/review/render.ts`, `src/cli/`, `src/types/tools/` |
| 2 | **Crear un artefacto de revisión confiable y verificar pack/origen.** Incluir head, pack canónico, hashes/contenido accesible y fingerprints de diagnósticos. Cierra A-2. | Evidencia generable y validación no tautológica. | L | Alto: schema y cachés incompatibles. | `src/types/review.types.ts`, `src/review/pack.ts`, `src/review/validate.ts`, `src/tools/get-review-pack.ts`, `src/tools/validate-review.ts`, `evals/eval_tools.mjs`, specs |
| 3 | **Incorporar salud/completitud del pack a la gate.** Generar findings deterministas y definir reglas para CI, specs, coverage y truncado. Cierra A-3. | `looks_good` deja de depender de que el LLM recuerde reportar degradación. | M/L | Alto: cambia veredictos existentes. | `src/review/gate.ts`, `src/review/validate.ts`, `src/review/pack.ts`, `src/types/review.types.ts`, `openspec/specs/review-verdict/spec.md` |
| 4 | **Corregir identificadores y contratos de salida de reviews/wrappers.** Cierra A-5 y A-10 tras reconciliar specs. | Reply/resolve reciben el id correcto; consumidores tipados. | M | Medio: compatibilidad de tools deprecated. | `src/client.ts`, `src/types/client.types.ts`, `src/tools/submit-review.ts`, `src/tools/inline-comment.ts`, `src/tools/inline-suggestion.ts`, specs y tests |
| 5 | **Endurecer evidencia y anchors.** Exigir evidencia para important, ligar path/rango y resolver comentarios solapados. Cierra A-4. | Menos findings formales pero falsos o mal anclados. | M | Medio: invalida reviews previamente aceptadas. | `src/review/validate.ts`, `src/review/render.ts`, `src/types/review.types.ts`, `README.md`, `openspec/specs/review-verdict/spec.md` |
| 6 | **Separar retries de lectura y escritura.** Cierra A-6; documentar resultado desconocido en mutaciones. | Menos duplicación de PRs/reviews/comentarios. | S/M | Medio: puede aumentar errores visibles y exigir reconciliación. | `src/client.ts`, `src/types/client.types.ts`, `src/__tests__/client.test.ts`, `openspec/specs/pr-management/spec.md` |
| 7 | **Hacer explícitos parse failures y truncado de analyzers.** Filtrar diagnósticos al diff conservado. Cierra A-8. | No confundir salida inválida con ausencia de findings. | M | Medio: más packs degradados visibles. | `src/review/analyzers/{exec,eslint,knip,dependency-cruiser,tsc}.ts`, `src/review/pack.ts`, `src/types/review.types.ts` |
| 8 | **Redefinir la identidad de `pack_hash`.** Añadir hash de política cruda y decidir source hash vs evidence hash. Cierra A-7. | Caché y auditoría con semántica coherente. | M | Alto: invalidación de entradas existentes. | `src/review/pack.ts`, `src/review/policy.ts`, `src/review/cache.ts`, `src/types/review.types.ts`, `openspec/specs/review-pack/spec.md` |
| 9 | **Unificar orquestación y estado por head.** Servicio compartido MCP/CLI, singleflight/lock, caché atómica y reutilización de worktree. Cierra A-9 y A-11. | Menos clones y trabajo/LLM duplicado; watch revisable. | L | Alto: concurrencia y ciclo de vida de snapshots. | `src/tools/get-review-pack.ts`, `src/tools/validate-review.ts`, `src/cli/review-pack.ts`, `src/review/cache.ts`, `src/review/worktree.ts` |
| 10 | **Reducir hotspots de forma incremental.** Extraer lifecycle de adapters, inspección de configs y tipos inline; actualizar `docs/evals.xml`. Cierra A-12 y el drift restante de A-10. | Menos duplicación sin refactor big-bang. | M | Medio: tocar reglas sensibles de adapters. | `src/review/analyzers/`, `src/review/policy.ts`, `src/review/symbols.ts`, `src/cli/review-pack.ts`, `src/types/`, `docs/evals.xml` |

## Lo que no revisé y por qué

- **No ejecuté `pnpm test`, typecheck, build, OpenSpec, analyzers ni evals.** El mandato era read-only y sin comandos de shell. Las métricas citadas son registros del repo, no resultados reproducidos.
- **No hice E2E contra Gitea o Forgejo.** Por tanto, quedan por validar en vivo la forma exacta de las respuestas de reviews, paginación de hilos y comportamiento tras 5xx en mutaciones. Las conclusiones anteriores se basan en el contrato y el flujo escritos en el código.
- **No revisé el código real del watch, su `state.json`, locks, caché externa ni `pack-error`.** Está fuera del worktree en el perfil Hermes; sólo leí sus referencias archivadas. No afirmo que esos mecanismos no existan.
- **No hice auditoría de seguridad.** El brief la excluye explícitamente; no evalué sandbox, credenciales, exploits de configs ni amenazas de repositorios no confiables.
- **No revisé todos los cambios archivados línea por línea.** Leí los siete specs canónicos completos y, del archivo, el diseño/propuesta/tareas de `deterministic-review` necesarios para comprobar intención y ubicación del watch.
- **No medí rendimiento.** El costo de clones repetidos, lecturas secuenciales de evidencia y fan-out de comentarios se infiere del código; requiere benchmark para cuantificarlo.
- **No revisé `out/`, `patches/`, `reports/` ni assets SVG en detalle.** No eran necesarios para las dependencias y contratos analizados; los sellos se evaluaron por su renderer, no visualmente.