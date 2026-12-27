# Hallazgos consolidados de la revisión de arquitectura (fase 1, 20-dic-2026)

> Unión de dos revisores independientes (glm-5.3 y kimi-k3.1-pro) sobre `main 236792e`.
> Muestra de 7 afirmaciones verificadas a mano (ciertas). Fuente: nota `tecolote-revision-arquitectura-2026-12-20`.

## Hallazgos consolidados (unión, con quién lo encontró)

### Altos

- **ARQ-1 — La ruta de publicación segura no es alcanzable; la alcanzable no tiene guardas** *(glm A-1,
  kimi A-1 — los dos lo vieron por separado)*. `publishReview` (gate que nunca aprueba, `src/review/publish.ts:12-13,42-49,75-90`)
  no la llama ninguna tool MCP (sólo tests). La única tool que publica es `submit_review`, cuyo enum acepta
  `approve` (`src/types/tools/submit-review.types.ts:45`) y lo mapea directo a `APPROVED` (`src/client.ts:370-374`)
  sin pasar por `validateReview` ni `computeVerdict`. El "never approve" es convención de biblioteca, no
  restricción del sistema. `renderReview` y la caché tampoco salen por la superficie MCP.
  **Verificado**: `grep -rn publishReview src` sólo devuelve `src/review/publish.ts:34` (+ tipos/tests).
  Matiz de kimi: el `approve` en `submit_review` fue decisión deliberada (design archivado 121-125) → la
  solución es añadir una operación `publish_validated_review`/`review` que ejecute pack→validate→render→publish,
  no romper la API genérica.
- **ARQ-2 — `validate_review` no liga la evidencia al head real** *(glm A-2; kimi A-2.2)*. Con
  `worktree_path` valida sin `expectedHeadSha`/`expectedPackHash` (`src/tools/validate-review.ts:84-88`);
  la rama automática sí pasa `expectedHeadSha` (`:111-116`) pero nunca `expectedPackHash`; el eval lo
  compara consigo mismo (`evals/eval_tools.mjs:137-139`). Agravante: `extractPrSummary(pr)` fuera del try
  (`:100`) y `withWorktree` sin `prNumber` (`:108-110`).
- **ARQ-3 — La cadena `ReviewPack → Review` no cierra** *(kimi A-2.1, A-2.3 — glm no lo vio)*.
  `DiffHunk`/`ChangedFile` no traen contenido ni hash de archivo (`src/types/review.types.ts:115-136`);
  `Review` exige `quote` + `content_sha256` del archivo completo (`:491-500`); el worktree se borra antes
  de devolver el pack (`src/review/worktree.ts:169-178`); `get_pr_diff` no alcanza y no hay tool
  `get_head_file`. Un cliente "sólo pack" no puede generar toda la evidencia sin salir del contrato MCP.
  Un blocker tool-backed sólo exige `rule_id` no vacío + evidencia válida (`validate.ts:343-371`): sin
  `diagnostic_fingerprint` el origen no queda ligado.
- **ARQ-4 — La gate ignora CI, specs, cobertura y truncado** *(kimi A-3 — glm no lo vio)*. `computeVerdict`
  sólo cuenta severidades (`src/review/gate.ts:21-64`) y no recibe el pack; analyzers no generan findings
  deterministas (`analyzers/registry.ts:89-107`). CI `failure`/`pending`/`no_checks`, openspec `unavailable`
  o exit≠0, policy `invalid`, analyzer `timed_out`, `limits.truncated` no mueven el veredicto por sí solos:
  el LLM decide si se vuelven findings. **Verificado**: `gate.ts:21-64` sólo mira severidades.
  Caso histórico en `tasks.md:122-123` (CI `pending` → `looks_good`; 8 packs con openspec `unavailable`).
- **ARQ-5 — Las tools inline confunden `review_id` con `comment_id`** *(kimi A-5 — glm no lo vio)*.
  `Client.inlineComment` devuelve `{ id: result.id }` de `submitReview` = **review id**
  (`src/client.ts:423-439`); `pr-management/spec.md:88-100` exige comment id; `inline_suggestion` igual
  (`src/tools/inline-suggestion.ts:14-27`). **Verificado** en `client.ts:423-439`. Los tests mockean
  `{id:456}` y no lo detectan.

### Medios

- **ARQ-6 — `pack_hash`: volátil y permisivo a la vez** *(glm A-3 + kimi A-7)*. Incluye `ci` y stdout de
  `openspec` (`pack.ts:101-128,234-253`) → `pending→success` cambia el hash aunque head y policy sean
  iguales, contra `openspec/specs/review-pack/spec.md:48-55`. En sentido contrario: una policy inválida
  se reduce a defaults sin conservar hash del documento crudo (`policy.ts:497-512`) → dos policies
  inválidas distintas pueden compartir hash (contra spec `:62-64`).
- **ARQ-7 — Evidencia no ligada al finding + drift README** *(glm A-4 + kimi A-4)*. Sólo `blocker` exige
  evidencia (`validate.ts:314-371`); un `important` sin evidencia se publica inline; la evidencia no se
  exige en el mismo `path` del finding ni en rango cambiado (`validate.ts:194-209,274-293`). README
  promete inline comments "non-overlapping" (`README.md:321,346-349`) y `render.ts:182-188` hace `.map()`
  sin dedupe (test `review-render.test.ts:78-82` lo confirma). **Verificado** en `render.ts:182-188`.
- **ARQ-8 — Retry genérico sobre mutaciones** *(kimi A-6 — glm no lo vio)*. `Client.request` reintenta
  429/5xx sin distinguir método (`src/client.ts:112-146`), también POST (crear review, replies, PRs);
  la propia descripción de `reply_comment` dice "do not retry blindly". **Verificado** en `client.ts:112-146`
  (retry `status===429||>=500` para todo método). Efecto exacto = hipótesis (depende de Gitea/proxy).
- **ARQ-9 — Rutas de error que se saltan `ok()/asToolError()`** *(glm A-5 — kimi no lo vio)*.
  `ValidationError` lanzado fuera del try en `create-pr.ts:13-20`, `update-pr.ts:25-27`,
  `inline-comment.ts:15-20`; `index.ts:327` no captura la promesa rechazada. Mitigante: Zod ya valida
  casi todo; el caso alcanzable es `validate-review.ts:100` (ARQ-2).
- **ARQ-10 — `list_review_comments` sin `review_id`: N+1 sin paginar ni tope** *(glm A-6 — kimi no lo vio)*.
  `GET /pulls/{n}/reviews` sin `limit/page` (`client.ts:235`) + `Promise.all` por review (`:238-245`).
  Contra `review-threads/spec.md:9` ("every review"). Límite por defecto de Gitea = hipótesis (50).
- **ARQ-11 — Dos parsers YAML artesanales (~700 líneas)** *(glm A-7 + kimi A-12)*. `policy.ts:39-374` y
  `analyzers/eslint.ts:243-618`; decisión de no depender de YAML runtime es deliberada, lo no deliberado
  es tener dos lexers que divergen. También el ciclo de vida preflight/run/timeout/coverage duplicado en
  `knip.ts:280-385` y `dependency-cruiser.ts:276-371`.
- **ARQ-12 — Salida inválida de analyzers = "cero diagnósticos"** *(kimi A-8 — glm no lo vio)*. JSON
  malformado/truncado → `parseEslintOutput` devuelve `[]` (`eslint.ts:124-140`) y cobertura `ran`
  (`:827-835`); igual en knip/dependency-cruiser. Además diagnostics puede traer paths omitidos de
  `changed_files` (truncado posterior, `pack.ts:226-249,314-329`).
- **ARQ-13 — Estado/watch/dedup fuera del ejecutable** *(glm A-12 + kimi A-9)*. Sin lock ni estado en
  el repo; caché `Map` sin consumidor productivo (`cache.ts:30-60`); cada pack clona y `validate_review`
  vuelve a clonar (`worktree.ts:93-104`, `validate-review.ts:108-116`); el watch (`tecolote-watch.py`,
  `pack-error`) vive en el perfil Hermes, fuera del worktree — **no revisado**.
- **ARQ-14 — Contratos de salida MCP sin tipo y specs que divergen** *(kimi A-10 — glm lo tocó en A-10)*.
  `SubmitReviewResult` es interfaz vacía (`submit-review.types.ts:53-59`); `approvePR`/`rejectPR` devuelven
  `{state}` (`client.ts:407-417`) vs spec `submit-review/spec.md:84-98`; `pr-management/spec.md:116-137`
  espera `"approved"/"changes_requested"` y el cliente usa `APPROVED/REQUEST_CHANGES`
  (`client.types.ts:24-30`); tests de wrappers usan minúsculas; `docs/evals.xml` sigue diciendo 9 tools.
- **ARQ-15 — MCP y CLI duplican orquestación y divergen en configuración** *(kimi A-11 + glm A-10)*.
  `get-review-pack.ts:25-74` vs `cli/review-pack.ts:130-158`; tool lee `process.env.GITEA_TOKEN`
  (`:65-73`) y `validate_review` arma el source con `process.env.GITEA_BASE_URL` (`validate-review.ts:105`)
  en vez de `client.getBaseUrl()`; la interfaz estrecha `ReviewPackClient` existe (`review.types.ts:355-361`)
  pero los tools tipan `Client` concreto. Mapa de eventos duplicado (`submit-review.ts:7-11` vs
  `client.ts:370-374`).

### Bajos / info

- **ARQ-16 — Doble registro de tools en `index.ts`** *(glm A-8)*: `toolRegistrations` (:153-262) e
  `inputSchemasByName` (:264-283); si falta la segunda, el error se degrada a "ValidationError" críptico.
- **ARQ-17 — Cursor decodificado dos veces** *(glm A-9)*: `client.ts:272-277` y `tools/list-prs.ts:26-27`.
- **ARQ-18 — Campos muertos del pack** *(glm A-11)*: `generated_at`/`worktree_path` declarados
  (`review.types.ts:305-307`) y documentados, nunca poblados (`pack.ts:234-254`).
- **ARQ-19 — Hotspots + tipos inline contra la regla del repo** *(kimi A-12)*: `eslint.ts` 859 líneas;
  `CliFlags` (`cli/review-pack.ts:23-31`), `SymbolsSectionContext` (`symbols.ts:49-57`),
  `CanonicalPackPayload` (`pack.ts:93-95`) inline contra `AGENTS.md:48-52`.

## Propuestas priorizadas (consolidadas)

| # | Propuesta | Cierra | Impacto | Esfuerzo | Riesgo |
|---|---|---|---|---|---|
| 1 | **Conectar la publicación al pipeline**: operación `publish_validated_review` (o tool `publish_review`) que haga pack→validate→render→publish con el evento de la gate; `submit_review` queda como API de bajo nivel documentada como "no pasa la gate" | ARQ-1 | Alto | M | Alto (cambia superficie MCP; decisión de producto) |
| 2 | **Cerrar el contrato de evidencia**: exigir/contrastar `head_sha` (y `pack_hash`) en la rama `worktree_path`; pasar `expectedPackHash` en la ruta normal; arreglar el eval tautológico; `diagnostic_fingerprint` en findings tool-backed | ARQ-2, ARQ-3 | Alto | M–L | Medio (schema/caché) |
| 3 | **Meter salud del pack en la gate**: findings deterministas por CI/specs/coverage/truncado, o al menos `incomplete` en vez de `looks_good` | ARQ-4 | Alto | M–L | Alto (cambia veredictos) |
| 4 | **Ids y contratos de salida**: separar `review_id`/`comment_id` (tools inline), reconciliar specs contradictorios, payloads tipados por tool, `docs/evals.xml` | ARQ-5, ARQ-14 | Alto | M | Medio (compat de tools deprecated) |
| 5 | **Evidencia y anchors**: exigir evidencia a `important`, ligar path/rango al finding, agrupar inline comments por `(path,line)` (o quitar la promesa del README) | ARQ-7 | Medio | M | Medio (invalida reviews previas) |
| 6 | **Retry sólo en lecturas** (o reconciliación en mutaciones) + corregir spec | ARQ-8 | Medio | S–M | Medio |
| 7 | **`pack_hash` con semántica explícita**: decidir `source_hash` vs `evidence_hash`; incluir SHA-256 del `.tecolote.yaml` crudo | ARQ-6 | Medio | M | Alto (invalida caché) |
| 8 | **Parse failures y truncado de analyzers explícitos**; filtrar diagnostics a `changed_files` | ARQ-12 | Medio | M | Medio |
| 9 | **Unificar orquestación y estado por head**: servicio `ReviewContext` compartido MCP/CLI, singleflight/lock, caché atómica, reusar worktree | ARQ-13, ARQ-15 | Medio | L | Alto (concurrencia) |
| 10 | **Higiene incremental**: `try/catch` del handler en `index.ts` + throws dentro del try; registro único de tools; YAML lexer compartido; paginar `/reviews` y acotar fan-out; campos muertos; tipos inline a `*.types.ts` | ARQ-9, ARQ-10, ARQ-11, ARQ-16–19 | Bajo–Medio | S–M | Bajo |

Orden sugerido: 1 y 2 primero (cambian garantías del sistema), luego 3 y 4 (contratos), 5–8, y 9–10 al final.

## Lo que está bien (no romper) — ambos coinciden

- Pureza de la tríada gate/validate/render: `computeVerdict` sin I/O (`gate.ts:21-64`), `assembleReviewPack`
  pura separada del orquestador (`pack.ts:210-254` vs `:301-347`), renderer determinista byte a byte
  (`render.ts:22-31,107-113`; test `review-render.test.ts:52-65`).
- Worktree aislado con cleanup en `finally` y token por `http.extraHeader` en env, nunca en URL/`.git/config`
  (`worktree.ts:31-41,95-100,169-179`), redacción del token en errores.
- Degradación con razón: `unavailable`/`timed_out`/`skipped`/`invalid` siempre con motivo
  (`ci.ts:67-88`, `specs.ts:239-248`, `symbols.ts:343-356`, `analyzers/registry.ts:76-99`, `policy.ts:497-513`).
- Runner de analyzers sin shell, SIGKILL al process-group, env sanitizado offline, allowlist de policy-check
  (`analyzers/exec.ts:34-75,125-144`, `analyzers/policy-check.ts:31-201`).
- Orden canónico UTF-16 sin locale en hash/truncado/dedupe/render (`canonical.ts:10-23`).
- Quirks de Gitea 28.4 documentados en código (`ci.ts:47-63`, `list-review-comments.ts:25`, `client.ts:196-202`).
- Compatibilidad de `submit_review.approve` y tools deprecated: decisión consciente (design archivado 121-125).
- Evals separados del validador (`evals/eval-v3-2026-12-16.md`); no confundir métricas del modelo con
  garantías del gate.

## Verificación hecha sobre los reportes

Muestra de 7 afirmaciones comprobadas a mano en el worktree (todas ciertas): `publishReview` sin llamadores
de producción · `submit_review` enum con `approve` · `validate_review` rama `worktree_path` sin
`expectedHeadSha` vs rama automática con él · `render.ts` `.map()` sin dedupe · `inlineComment` devuelve
`result.id` de `submitReview` · retry 429/5xx sin distinguir método · `computeVerdict` sólo mira severidades.

No verificadas (quedan como hipótesis de los modelos): límite de página por defecto de Gitea (50), efecto
real de un retry sobre POST tras 5xx, varianza cross-machine del stdout de `openspec` en `pack_hash`.

## Lo que no se revisó

- Seguridad (fuera de alcance; auditoría 17–18 dic aparte).
- El watch externo (`tecolote-watch.py`, `review_artifact.py`, skills del perfil) — no está en el repo.
- Runtime: no se corrieron tests/build/typecheck/E2E (agente read-only).
- Scoring Python de `evals/`; `README.es.md` línea a línea.
