## Context

Fase F2 del plan de integración (`reviews/2026-12-20-arquitectura/PLAN-INTEGRACION.md`, sección
"F2 — version-review-evidence"). Cierra ARQ-3, ARQ-6 y ARQ-7. Punto de partida (`archivo-redactor`,
`49cc161`): `pack_hash` es el SHA-256 del payload canónico completo menos `symbols`
(`src/review/pack.ts:101-128`, `src/review/canonical.ts`); `ChangedFile` no lleva hash de contenido;
`ReviewPolicy` no guarda el `.tecolote.yaml` crudo; `verifyEvidenceAgainstHead`
(`src/review/validate.ts:194-293`) lee siempre el head; `renderReview` emite un inline por finding
(`src/review/render.ts:182-188`); `get_review_pack` es la única tool de evidencia (18 tools).

## Goals

- Dos hashes con semántica explícita: `source_hash` (contenido del PR) y `evidence_hash` (lo
  observado: CI, validación de specs, cobertura, diagnósticos, truncado).
- Un `Review` v2 puede cerrar su evidencia contra el pack: hash de contenido por archivo en head y
  merge-base, `side: 'old'` para borrados, `policy.source_sha256`, `diagnostic_fingerprint`.
- Un cliente sólo-MCP puede obtener la evidencia exacta (rango acotado, lado `new`/`old`) sin
  traer archivos completos ni el worktree.
- v1 sigue validando y renderizando igual, byte a byte.

## Non-Goals

- No se incrustan archivos completos en el pack ni se añade partial clone/`--depth` (YAGNI del plan).
- No se toca la gate determinista, la publicación (`F3`) ni la salud del pack (`F4`).
- No se cambia el default: `pack_version: v2` y `Review` v2 son opt-in; el default sigue v1 hasta F3.
- No se añade tool `get_cached_review` (diferida a F6).

## Decisions

### D1 — Dos hashes, no uno (ARQ-6)

`source_hash` = SHA-256 del JSON canónico de `{version: 2, repo, pr_number, base_sha, head_sha,
merge_base, changed_files, specs: {has_openspec, requirements}, policy, limits: {max_files,
max_diff_lines}}` (policy incluye `source_sha256`; `ci`, `symbols` y lo observado de `specs`
—`status`, `validation`, `list`— fuera). `evidence_hash` = SHA-256 de `{source_hash, ci,
specs.status, specs.validation, specs.list, coverage (con analyzers), diagnostics,
limits.truncated, limits.omitted}`. `computePackHash` v1 se conserva tal cual para packs v1.

- *Alternativa considerada:* seguir con un solo `pack_hash` y sacar `ci` de él. **Rechazada:**
  entonces un cambio de CI no se ve en ningún hash y no hay forma de saber si la evidencia
  observada corresponde al mismo estado.
- *Consecuencia:* un `Review` v2 declara `source_hash` y `evidence_hash`; la publicación (F3) ata
  por `source_hash`.

### D2 — `pack_version: v2` opt-in, v1 congelado

`assembleReviewPack` acepta `pack_version` (default `v1`). Con `v2` emite `source_hash` +
`evidence_hash` y `ChangedFileV2`/`ReviewPolicyV2`; con `v1` el payload y el `pack_hash` no
cambian. `PackVersion` gana `V2 = 'v2'`; `get_review_pack` y `buildReviewPack` aceptan
`pack_version` opcional.

- *Alternativa considerada:* migrar el default a v2 ya. **Rechazada:** el plan lo fija para F3,
  cuando la publicación use `source_hash`; hoy rompería comparaciones de `pack_hash` de reviews
  existentes sin ganancia.

### D3 — Hashes de contenido por archivo, head y merge-base (ARQ-3)

Cada `ChangedFileV2` lleva `head_content_sha256` (hash del blob en el head; `null` si el archivo
fue borrado o el entry no es blob) y `merge_base_content_sha256` (hash del blob en el merge-base;
`null` si es nuevo o no es blob), calculados con `git ls-tree` + `git cat-file blob` sobre el
worktree aislado (sin traer el contenido al pack). `policy.source_sha256` es el SHA-256 de los
bytes crudos del `.tecolote.yaml` (`null` si no hay archivo), leídos del blob del head
(`loadPolicyV2({headDir, headSha})`) antes de parsear; un v1 no lleva `source_sha256` (su payload
queda congelado).

- *Alternativa considerada:* leer los archivos y hashearlos con `node:crypto`. **Rechazada:**
  el blob de git ya es el contenido exacto y `git cat-file` evita depender de la codificación del
  checkout; ambos hashes son SHA-256 del contenido, no el OID SHA-1 de git.

### D4 — `get_review_evidence`: query acotada sobre el snapshot

Tool read-only con `owner`, `repo`, `number`, `requests[]` (máx. 50) y `side` por request
(`new` default, `old` para borrados). Cada request lleva `path`, `line`, `end_line?`; rango máximo
400 líneas. Devuelve por request `{path, side, line, end_line, quote, content_sha256}` y en la
raíz `{head_sha, merge_base, source_hash}`. Rechaza `path` absoluto o con `..`, más de 50 requests,
rangos de más de 400 líneas, y `expected_head_sha`/`expected_source_hash` que no coincidan con el
snapshot reconstruido. No devuelve más que el rango pedido (máximo 400 líneas por request).
El `source_hash` que devuelve la tool se calcula con una ruta source-only (diff, policy con
`source_sha256`, `specs` declarativo y hashes de contenido), sin CI, CLI de openspec, analyzers ni
símbolos.

- *Alternativa considerada:* extender `get_review_pack` con `requests`. **Rechazada:** el pack es
  canónico y hasheable; meterle contenido variable rompe el hash y su contrato.

### D5 — Reglas de evidencia v2 (ARQ-7)

Para `Review` v2 (`schema_version: "2"`, sin `verdict` declarado) `validateReview` aplica cinco
reglas: (1) `important` sin evidencia válida baja a `nit` y se registra el downgrade (nunca
inline); (2) `blocker`/`important` con `origin: tool|policy` exigen `diagnostic_fingerprint` igual al `fingerprint` que el
pack ya registra por diagnóstico, con `tool`, `rule_id`, `path` y `line` iguales a los del finding, o
el review es inválido;
(3) al menos una evidencia ancla el `path` y el rango principal (`start_line..end_line`) del
finding; (4) evidencia `side: 'old'` se verifica contra el blob del merge-base; (5) un finding
fuera del diff no genera inline. v1 no cambia.

Precisiones de implementación: la degradación v2 encadena `blocker` `agent` sin evidencia →
`important` → `nit` (dos registros en `downgrades`); la regla (3) aplica a los `blocker`/`important`
que sobreviven a las degradaciones (los `nit` quedan exentos); la regla (2) compara
`diagnostic_fingerprint` contra `options.v2.diagnostics` (diagnósticos del pack) con `rule_id`, `path` y
`line` iguales al finding; en v2 la exigencia v1 de `rule_id` en blockers `spec`/`ci` no se aplica:
esos dos orígenes sólo requieren anclaje (la regla (2) cubre `tool`/`policy`); la evidencia
`side: 'old'` se lee con `readBlobAt` del blob del merge-base (`options.v2.mergeBase`; sin él la
evidencia es inválida con `missing-merge-base`, y un fallo de git al leerlo da
`merge-base-unreadable: …` en vez de lanzar); el lado de un finding v2 para inline y filtro de diff se
deriva de su evidencia ancla **válida** (`renderReview` recibe `options.evidenceValidations`, default
`'new'`, sin agregar `side` a `FindingV2`); la regla (5) se aplica en `renderReview` con
`options.changedFiles` (sin `changedFiles` no filtra) y el finding sigue en el cuerpo Markdown.
Mientras F3 no cablee los llamadores, `validateReview` es **fail-closed** para v2: sin
`options.v2` (contexto del pack: `mergeBase?`, `diagnostics`, `expectedSourceHash?`,
`expectedEvidenceHash?`) un `Review` v2 es inválido con error en `schema_version`; la publicación v2 y
la tool `validate_review` para v2 (que también pasará `changedFiles`/`evidenceValidations` al render)
entran en F3.

- *Alternativa considerada:* aplicar las reglas también a v1. **Rechazada:** invalidaría reviews
  existentes y el plan pide v1 congelado.

### D6 — Inline agrupado por `(path, side, line)`

`renderReview` agrupa los findings `blocker`/`important` por `(path, side, start_line)` en un solo
inline con los cuerpos en orden canónico; `side: 'old'` no colisiona con `new`. Para `Review` v1
(sin `side`) la salida es byte-idéntica a la actual.

Precisiones de implementación: el agrupado aplica sólo a `Review` v2 (un v1 conserva un inline por
finding aunque compartan `(path, start_line)`, fijado por un golden de body + inline); los cuerpos se
unen con línea en blanco (`\n\n`) en el orden canónico de `findings`; el filtro de la regla (5) corre
antes de agrupar; `InlineComment` gana `side?` que sólo se emite en v2 (en v1 el objeto no lleva la
propiedad), derivado de la evidencia ancla válida con `evidenceValidations` (default `'new'`).

- *Alternativa considerada:* mantener un inline por finding y sólo ordenar. **Rechazada:** Gitea
  rechaza o duplica comentarios en la misma línea y el README promete "non-overlapping".

## Risks

- *Riesgo:* los hashes nuevos cambian goldens de tests existentes. *Mitigación:* v1 congelado; los
  goldens v2 se añaden como fixtures nuevos y v1 se verifica byte a byte.
- *Riesgo:* `git cat-file` por archivo cambiado es lento en PRs grandes. *Mitigación:* sólo se
  calcula en packs v2 y sobre archivos no truncados.
- *Riesgo:* el fingerprint del diagnóstico cambia si el analizador cambia su mensaje.
  *Mitigación:* el finding v2 copia el `fingerprint` que el pack ya publica para su diagnóstico
  (`computeFingerprint` en `src/review/analyzers/normalize.ts`), y el validador exige que exista un
  diagnóstico del pack con ese fingerprint y la misma tupla `tool`/`rule_id`/`path`/`line`.

## Testing strategy

TDD por tarea: tipos v2 (compilación/`expectTypeOf`), goldens de `source_hash`/`evidence_hash`
(`src/__tests__/review-pack.test.ts`), hashes de contenido con fixture de 1 modificado + 1 borrado,
tests de tool (`src/__tests__/tools/get-review-evidence.test.ts`), una prueba por regla de
evidencia v2 (`src/__tests__/review-validate.test.ts`) y de inline agrupado
(`src/__tests__/review-render.test.ts`), más un test de render v1 byte-idéntico.
