## Context

`tecolote` es un MCP server de Gitea: 16 tools de lectura/escritura de PRs, reviews e hilos. La
review la produce un agente externo (perfil Hermes `revisor-de-codigo`) que lee diff,
specs y CI y publica con `submit_review` como `tecolote-review`. El watch (`tecolote-watch.py`)
ya es determinista por `head.sha`, pero el contenido de la review no: el modelo decide
severidades, veredicto y evidencia con criterio libre sobre texto, sin input canónico ni
validación de citas. Eso produce el mismo head con veredictos distintos y hace imposible auditar
por qué una review bloqueó.

Este change implementa la capa determinista del plan
`~/.config/tecolote/plans/2026-12-15_082504-tecolote-deterministic-review.md`: un `ReviewPack` canónico
construido sin LLM, un `Review` JSON con evidencia verificable, una gate pura verdict→event y un
renderer estable. El LLM deja de inventar hechos y pasa a explicar/priorizar sobre evidencia
congelada.

## Goals / Non-Goals

**Goals:**

- Producir un `ReviewPack` reproducible por `(repo, head_sha, config_hash)`: diff canónico con
  líneas cambiadas, requirements OpenSpec con `archivo:línea` + salida real de `openspec
  validate`, snapshot de CI, policy del repo, límites declarados y `pack_hash` estable.
- Exponerlo con una tool MCP de sólo lectura `get_review_pack` y un CLI equivalente sin LLM.
- Validar `Review` JSON: esquema cerrado, evidencia por `archivo:línea` + hash de contenido
  contra el head, dedupe/orden canónico, degradación de blockers sin evidencia válida.
- Calcular `verdict` y `event` de forma pura (misma tabla de coerción para todos los casos; nunca
  `approve`) y renderizar Markdown determinista desde el JSON.
- Permitir adaptadores opcionales (`tsc`, `ast-grep`, y luego `knip`/`dependency-cruiser`/ESLint)
  como evidencia normalizada; CodeGraph como proveedor opcional de símbolos/impacto sólo si el
  spike lo justifica.
- Mantener el producto dependency-light: ninguna dependencia runtime nueva; binarios externos
  invocados por adaptadores; sin ejecutar código del PR por defecto.

**Non-Goals:**

- No prometer determinismo bitwise de la prosa del LLM; se congela la evidencia, la gate, el
  event y la caché.
- No sustituir el estado de CI ni correr los tests del repo revisado en el MVP.
- No agregar RAG/vector DB ni un segundo servidor MCP como dependencia; CodeGraph/Serena/Semgrep
  son adaptadores opcionales, no el núcleo.
- No aprobar, mergear ni escribir en el repo revisado; el techo sigue siendo
  `comment`/`request_changes` y la decisión es humana.
- No hardcodear rutas del vault/homelab ni reglas específicas de Ricardo en el paquete npm.

## Architecture

```
PR head SHA
  -> worktree read-only aislado (scratch/tmp, nunca el checkout del usuario)
  -> ReviewPack builder: diff canónico + changed_line_ranges + specs (OpenSpec) +
     CI snapshot + policy (.tecolote.yaml) + analyzers opcionales (tsc/ast-grep/...)
  -> ReviewPack JSON canónico + pack_hash (sin timestamps ni rutas absolutas)
  -> Rule engine determinista: findings tool-backed
  -> LLM (capa narrativa, prompt/model hash): consume SÓLO el pack; propone hallazgos con citas
  -> validate_review: schema + cita por línea/contenido + degradación + gate verdict→event
  -> render determinista (Markdown + inline comments)
  -> submit_review como tecolote-review (comment / request_changes; nunca approve)
```

El pack y la review se guardan como artefactos de auditoría (`pack.json`, `review.json`,
`preview.md`, `pack_hash`, `prompt_hash`, modelo). Mismo `pack_hash` + mismo `prompt_hash` +
mismo modelo ⇒ se reutiliza la review cacheada; sólo `--force` regenera.

## Decisions

### Decisión 1: dos capas (pack determinista + narrativa LLM), no un prompt más estricto

**Opción elegida:** la capa determinista construye evidencia y bloqueantes de herramientas; el
LLM redacta explicación, prioridad, arquitectura y fixes sobre ese pack.

**Alternativas consideradas y descartadas:**
- Reforzar el prompt/skill con más reglas: ya se intentó (protocolo v2) y sigue dependiendo del
  juicio libre; el mismo head puede cambiar de veredicto.
- Self-consistency (varias corridas y votar): caro, lento y no crea evidencia verificable.
- Reemplazar el LLM por reglas puras: pierde la lectura de arquitectura y explicación útil.

### Decisión 2: `get_review_pack` compuesto + `validate_review`, no una tool por analizador

**Opción elegida:** una tool read-only que devuelve el pack completo y una tool/validator para
el `Review` JSON. Los adaptadores y el renderer son módulos internos/CLI.

**Alternativas consideradas y descartadas:**
- Exponer una tool MCP por herramienta (`codegraph_impact`, `tsc_diagnostics`, etc.): infla la
  superficie del contrato (hoy 16 tools), obliga a mantener listas de nombres y expone detalles
  de binarios opcionales al cliente.
- Que el agente corra los comandos por su cuenta: vuelve no canónico el input y difícil de
  auditar; el ordering/truncado depende de la sesión.

### Decisión 3: `pack_hash` sobre JSON canónico sin datos volátiles

**Opción elegida:** canonical JSON (claves ordenadas, sin timestamps, sin rutas absolutas, sin
orden de sistema de archivos) + SHA-256; `generated_at` y ubicación del worktree van fuera del
hash/artefacto canónico.

**Alternativas consideradas y descartadas:**
- Hashear el diff crudo de Gitea: no incluye specs parseados, CI, policy ni diagnósticos; dos
  packs distintas colisionarían en el mismo hash.
- Hash de la salida del filesystem: el orden de `fs.readdir` y las rutas temporales cambian
  entre corridas.

### Decisión 4: evidencia validada por contenido, no "revisión de la revisión" por LLM

**Opción elegida:** cada cita referencia `path`, `line` (y `end_line` opcional), `quote` y
`content_sha256`; el validator relee el head y degrada el hallazgo si no coincide. Un blocker
de origen `agent` sin evidencia válida baja de severidad; uno de origen `tool`/`policy`/`spec`/`ci`
debe traer `rule_id` y evidencia del pack.

**Alternativas consideradas y descartadas:**
- Segunda pasada del LLM: es otro juicio estocástico, ya probado y no reproduce errores.
- Confiar en la cita escrita por el agente sin verificarla: una línea inventada no se detecta
  hasta que un humano la lee.

### Decisión 5: gate verdict→event pura, nunca `approve`

**Opción elegida:** función pura `computeVerdict(findings, author)` con la tabla existente
(≥1 🔴 y autor ≠ `tecolote-review` ⇒ `request_changes`; ≥1 🔴 y autor = bot ⇒ `comment`; sólo
🟡 ⇒ `comment` + `se ve bien (con notas)`; sólo 🔵/nada ⇒ `comment` + `se ve bien`). El LLM no
elige el event de publicación ni puede producir `approve`.

**Alternativas consideradas y descartadas:**
- Dejar que el modelo sugiera el event y sólo validar que "suene": reproduce la contradicción
  verdict/event ya observada entre corridas.
- Quitar `approve` del protocolo de sumisión del MCP server: rompe compatibilidad con clientes y
  el contrato actual de `submit_review`; la gate del reviewer v3 lo prohíbe sin cambiar la tool.

### Decisión 6: caché por `pack_hash` + `prompt_hash` + modelo

**Opción elegida:** clave `(owner, repo, head_sha, pack_hash, prompt_hash, model_id)`; cache hit
devuelve review/findings/render sin nueva llamada LLM; `--force` explícito regenera; head o
config distinta ⇒ cache miss.

**Alternativas consideradas y descartadas:**
- Cachear por `head.sha`: si cambia la política, las reglas o el prompt, el cache sirve una
  review vieja.
- No cachear: dos corridas del mismo head pueden publicar reviews distintas sin que nada lo
  justifique.

### Decisión 7: checks locales opt-in y aislados; CI es la fuente de tests

**Opción elegida:** `openspec validate` y `tsc --noEmit` pueden correrse en worktree read-only
sin red en el MVP si el repo está configurado; cualquier comando de `.tecolote.yaml` requiere
`--run-checks` explícito, timeout, sin instalación de paquetes y sin red; los tests del repo se
siguen leyendo del estado de CI. Worktree en `mktemp`/scratch y se limpia siempre.

**Alternativas consideradas y descartadas:**
- Correr `pnpm install` y tests del PR en el review-pack: instala código no confiable, consume
  red/tiempo y duplica lo que ya dice el CI.
- Ejecutar cualquier `run` de `.tecolote.yaml` por default: un PR de fuera puede traer comandos
  maliciosos; el producto self-hosted debe requerir opt-in.

### Decisión 8: adaptadores opcionales; CodeGraph sólo si el spike lo gana

**Opción elegida:** interfaz `analyzer` con `available/run` y `coverage`; `tsc` y `ast-grep`
primero, `knip`/`dependency-cruiser`/ESLint según config del repo; `codegraph` como
`symbols_provider` opcional con `confidence`/límites y `unavailable` si falta índice. Spike
timeboxed antes de fijarlo como recomendación.

**Alternativas consideradas y descartadas:**
- Meter CodeGraph/Semgrep/Serena como dependencias npm del servidor: peso, licencias y lock-in;
  el paquete `tecolote` hoy tiene sólo 3 deps runtime y debe seguir portable.
- Correr `codegraph init` automáticamente sobre cada repo: crea `.codegraph/` y un índice que
  el repo quizá no quiere; va como paso explícito/opt-in.

### Decisión 9: policy versionada en el repo (`.tecolote.yaml`) y lentes en el perfil

**Opción elegida:** `.tecolote.yaml` v1 versionado en cada repo: `version`, `symbols`, `checks`,
`rules`, `limits`. Si falta, el pack usa defaults seguros y `policy.status: "missing"`; si es
inválida, `policy.status: "invalid"` con el error, nunca se ignora en silencio. Las lentes de
arquitectura/vault viven en el perfil del revisor, no en el paquete.

**Alternativas consideradas y descartadas:**
- Reglas hardcodeadas por repo dentro del código del MCP: acopla el producto al homelab y lo
  vuelve inmantenible para otros usuarios self-hosted.
- Leer el vault de Ricardo desde el servidor: rompe portabilidad y filtra rutas personales al
  producto.

### Decisión 10: adaptadores y orden de render canónicos

**Opción elegida:** el pack ordena archivos por path ascendente, diagnostics por
`(path, line, tool, rule_id, fingerprint)`, findings por `(path, start_line, rule_id, id)` y
hace truncado determinista por prioridad (specs/contratos/seguridad, luego resto, con `limits`
y `omitted` explícitos). El renderer produce siempre las mismas secciones (Resumen,
Verificación, Matriz de requisitos, Hallazgos, Arquitectura / system design, No revisado) e
inline comments sólo para 🔴/🟡.

**Alternativas consideradas y descartadas:**
- Dejar el orden al LLM: dos corridas del mismo JSON producen Markdown distinto y complica
  diffs/auditoría.
- Ordenar por llegada de adapters: el orden de ejecución de binarios externos no es estable.
