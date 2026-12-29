<p align="center">
  <img src="assets/logo.svg" alt="tecolote" width="560">
</p>

<p align="center">
  <b>El revisor que tu Gitea nunca tuvo.</b><br>
  Hallazgos precisos en la línea exacta. Humano siempre en el ciclo. Nunca mergea.
</p>

<p align="center">
  <a href="https://github.com/ricardoglez/tecolote/actions/workflows/ci.yml"><img src="https://github.com/ricardoglez/tecolote/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="Licencia: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white" alt="Node >= 22">
  <img src="https://img.shields.io/badge/MCP-stdio-5b5bd6" alt="MCP stdio">
  <img src="https://img.shields.io/badge/Gitea%20%2F%20Forgejo-self--hosted-609926?logo=gitea&logoColor=white" alt="Gitea / Forgejo">
  <img src="https://img.shields.io/badge/OpenSpec-nativo-8a5cf6" alt="OpenSpec nativo">
</p>

<p align="center"><a href="README.md">English</a> · Español</p>

**tecolote** es un servidor [MCP](https://modelcontextprotocol.io) que le da a los agentes de código
**manos para revisar pull requests de Gitea**: comentarios inline anclados a líneas del diff, hilos de
review que se pueden resolver, respuestas dentro de un hilo, paginación por cursor y errores tipados
en lugar de ruido HTTP.

Trae además un **flujo de review determinista**: un `ReviewPack` canónico
(`get_review_pack` / `tecolote-review-pack`), validación estricta de Review JSON con evidencia
verificada (`validate_review`) y una gate pura de veredicto que nunca aprueba.

21 herramientas · 64 archivos de test / 812 tests · OpenSpec nativo · MIT · self-hosted · Sin SaaS,
sin telemetría. Funciona contra Gitea y Forgejo.

<details>
<summary><b>Contenido</b></summary>

- [¿Por qué otro servidor MCP de Gitea?](#por-qué-otro-servidor-mcp-de-gitea)
- [Notas de campo: lo que nos enseñaron 124 PRs reales](#notas-de-campo-lo-que-nos-enseñaron-124-prs-reales)
- [El set dorado: evaluar al revisor con código](#el-set-dorado-evaluar-al-revisor-con-código)
- [OpenSpec nativo](#openspec-nativo)
- [El repo se revisó a sí mismo: hallazgos, plan y cambios entregados](#el-repo-se-revisó-a-sí-mismo-hallazgos-plan-y-cambios-entregados)
- [Requisitos](#requisitos) · [Instalación y uso](#instalación-y-uso) · [Herramientas](#herramientas)
- [CLI: `tecolote-review-pack`](#cli-tecolote-review-pack)
- [La parte que importa: dos tipos de comentarios](#la-parte-que-importa-dos-tipos-de-comentarios)
- [Scopes del token](#scopes-del-token) · [Configuración](#configuración)
- [Flujo de review determinista y evidencia](#flujo-de-review-determinista-y-evidencia)
- [Packs y reviews versionados (v2)](#packs-y-reviews-versionados-v2)
- [Publicación validada](#publicación-validada-publish_validated_review) · [Sello de estado del review](#sello-de-estado-del-review)
- [Limitaciones](#limitaciones) · [Arquitectura](#arquitectura) · [Desarrollo](#desarrollo) · [Licencia](#licencia)

</details>

## ¿Por qué otro servidor MCP de Gitea?

La mayoría de los servidores MCP de Gitea exponen cientos de tools CRUD auto-generadas. Este es
deliberadamente pequeño y **con forma de review**: modela la diferencia entre los dos tipos de
comentario de PR — un comentario de línea de tiempo y un comentario de review anclado a una línea —
porque eso es exactamente lo que los agentes hacen mal. Todo lo demás (`list`, `get`, `create`,
`update`) existe para sostener ese flujo.

- **Tools con forma de review** — veredictos con hallazgos inline (`submit_review`), respuestas
  ancladas e hilos resolubles.
- **Semántica de comentarios bien hecha** — un comentario de línea de tiempo no es un comentario de
  review, y el servidor hace la diferencia explícita y exigible.
- **CI de un vistazo** — `get_commit_status` devuelve el estado combinado más cada check
  (`context`, `status`, `description`, `target_url`).
- **Reviews deterministas** — un `ReviewPack` canónico (diff, requirements de OpenSpec, snapshot de
  CI, policy del repo), un validador de Review JSON con evidencia verificada, un renderer Markdown de
  secciones fijas y una gate pura de veredicto que nunca aprueba ni mergea.
- **Símbolos opcionales** — `symbols: codegraph` arma un call graph heurístico dentro del worktree
  aislado (nunca es gate, nunca en tu checkout).
- **Humano al mando** — tecolote nunca mergea; aprobar, pedir cambios y comentar son tools para
  *tu* agente, y la decisión de merge queda en ti.
- **Silencioso por defecto** — transporte stdio, dos variables de entorno, sin telemetría.

## Notas de campo: lo que nos enseñaron 124 PRs reales

tecolote se probó a sí mismo en el repo del portfolio del autor — **124 PRs (121 mergeados)**
revisados por el agente a través del MCP — y ese historial se analiza offline y de forma
determinista con `evals/extract_portfolio_corpus.py` + `evals/analyze_portfolio_feedback.py`
(resultados en `evals/portfolio/feedback.json`; el set dorado vive en `evals/golden-prs.yaml` y se
detalla [más abajo](#el-set-dorado-evaluar-al-revisor-con-código)).

**Qué dicen los datos del code review con IA**

- **66 PRs, 119 reviews, 134 hallazgos**: 83 `nit`, 49 `important`, 2 `blocker`.
  **El 62% son nits** — deben quedar fuera de la gate de merge. La gate de tecolote sólo devuelve
  `looks_good` / `looks_good_with_notes` / `changes_required` y nunca aprueba.
- **El 47% de los hallazgos cae en documentación/specs**, no en líneas de código (`openspec/` 44,
  `docs/` 12, otros `.md` 7; contra `apps/` 67, `scripts/` 6). Un revisor que sólo mira el diff de
  código se pierde la deriva de contrato/spec que de verdad desorienta a un equipo — y buena parte
  de esa deriva era sobre mantener los specs consistentes (ver [OpenSpec nativo](#openspec-nativo)).
- **El seguimiento funciona cuando los hallazgos son accionables**: 61 hallazgos se resolvieron
  entre rondas consecutivas vs 17 persistentes (**78% resueltos**; los 17 incluyen 5 `important` y
  12 `nit`). Mantener ids `F-n` estables es lo que hace posible ese seguimiento ronda a ronda.
- **El request changes no se vuelve deadlock**: 5 reviews devolvieron `changes_required` (en 4
  PRs); los 4 PRs se mergearon tras 1–4 rondas de re-revisión (mediana 2 rondas al merge, mediana
  0.2 h review→merge). 23 PRs se mergearon con hallazgos aún abiertos en la última review — sobre
  todo nits.
- **Lo estructurado le gana a la prosa**: antes del protocolo v3 (sello, gate, Review JSON
  tipado) las reviews promediaban 0.98 hallazgos/review y 16 hallazgos estructurados; con v3 es
  1.24 hallazgos/review y 45 estructurados (52 reviews pre-sello vs 67 v3). La estructura vuelve
  medible la localización y la evidencia en lugar de cuestión de opinión.

**En qué se diferencia de los bots de code review típicos**

- **Self-hosted y sin ruido** — servidor MCP + CLI para Gitea/Forgejo; sin SaaS, sin telemetría,
  tu código no sale de tu instancia, y los comentarios caen como hilos anclados al diff que tu
  agente puede resolver o responder.
- **Guardarraíles deterministas alrededor del modelo** — el LLM propone, el código exige. Cada
  review se valida contra un `ReviewPack` canónico (hashes de fuente, evidencia, CI y política),
  cada hallazgo `blocker`/`important` debe traer una cita verificada línea por línea contra el
  snapshot (`content_sha256`), y la evidencia que no verifica se rechaza o se degrada antes de
  publicar. No se cuelan números de línea inventados.
- **Nunca aprueba ni mergea** — el techo de evento es `comment` / `request_changes`; la decisión
  de merge queda en humanos. La gate son funciones puras, no otra llamada al LLM.
- **La salud del pack es explícita** — CI caído o sin datos, specs ausentes, política inválida,
  analizadores degradados y packs truncados se vuelven hechos de salud que la review debe
  reconocer; una review ya no puede decir "looks good" ignorándolos en silencio.
- **Se mide con código, no con un juez LLM** — benchmarks públicos como AACR-Bench (y productos
  tipo open-code-review) puntúan con un juez LLM y datasets etiquetados por humanos. El ciclo de
  retroalimentación de tecolote congela su propio historial de PRs, lo reproduce offline con un
  juez determinista y es reproducible sin red ni llamadas a modelos.
- **Evidencia antes que vibra** — los hallazgos llevan `origin` (`agent`, `ci`, `spec`, `policy`,
  `tool`), ids estables, severidad y hashes de las citas, así que "¿esto se arregló en la
  siguiente ronda?" es una consulta, no una discusión.

## El set dorado: evaluar al revisor con código

La calidad de las reviews se mide con un arnés determinista, no con la opinión de otro LLM.
`evals/golden-prs.yaml` (v1) congela **13 casos**:

- **5 PRs reales** — fijados por `base_sha` y `head_sha`, así que una re-corrida nunca depende del
  estado vivo del PR. El veredicto, evento y hallazgos esperados salen de las propuestas
  guardadas; dos de ellos traen una contradicción de spec bloqueante.
- **8 casos mutantes** — parches de defecto sembrados sobre el propio tecolote
  (`evals/mutants/`), desde un `any` nuevo o un export muerto (`nit`) hasta una validación de
  entrada ausente, un fallo silencioso al resolver un hilo, un secreto en el log o una violación
  del contrato de eventos (`blocker`). Cada mutante se materializa en un snapshot temporal.

Los **8 casos mutantes** están fijados a `base_sha` `3eadf6e9…`, el commit congelado del snapshot
público 0.3.0: una raíz huérfana preparada para el espejo público (la raíz de la rama
`espejo-publico-v0.3.0` en el origin de Gitea del autor, así que cualquier clon de ese origin lo
contiene). **No** es la raíz de la historia git de este repositorio y todavía no está publicado en el
espejo de GitHub, así que mientras el espejo no se empuje el subconjunto de mutantes corre desde un
clon que contenga ese commit. `evals/golden-prs.yaml` separa dos identidades: `repo` (el slug
público que va al pack, al prompt y al reporte) y `local_repo` (el nombre del directorio del clon que
se busca bajo `--repo-root`, por omisión el último segmento de `repo`). Los 5 snapshots de casos
reales viven en la historia privada de Gitea del autor — sus `local_repo` son `tecolote`,
`workspace-map` y `lora-bridge` —, así que alguien de fuera puede re-correr el subconjunto de
mutantes con su propio reviewer. Este repositorio publica la lista de casos, el arnés, los resultados
guardados y los reportes.

Cada caso corre **k = 3** veces → **39 runs por evaluación**. El revisor corre offline — sin Gitea,
sin CI, sin publicar — lee el ReviewPack congelado, y cada Review JSON pasa por el `validateReview`
real contra el snapshot. El puntaje es código Python (`evals/eval-review.py`,
`evals/eval_tools.mjs`): **juez determinista, cero llamadas a modelos**. Desde v4 toda review debe
además reconocer el hecho `ci: unavailable` del pack; esos findings de acknowledgment se cuentan
aparte y no mueven el veredicto.

Se miden: estabilidad de veredicto y evento entre las k corridas, acierto de veredicto/evento
esperado, blocker recall, validez de evidencia (cada línea citada existe en el snapshot), falsos
positivos por corrida, errores de parseo, validez de esquema, findings de acknowledgment por
corrida, latencia y tokens.

| Métrica | baseline (pre-v3, 2026-12-15) | v3 (2026-12-16) | v4 (2026-12-26) |
|---|---|---|---|
| estabilidad de veredicto | 69.2% | 100% | 100% |
| estabilidad de evento | 92.3% | 100% | 100% |
| acierto de veredicto esperado | 69.2% | 92.3% | 92.3% |
| acierto de evento esperado | 87.2% | 100% | 100% |
| blocker recall | 83.3% | 100% | 100% |
| validez de evidencia | 99.6% | 100% | 100% |
| falsos positivos / corrida | 1.03 | 0.77 | 0.90 |
| latencia media | 111.7 s | 140.7 s | 59.5 s |

El set discrimina: el cambio de protocolo (Review JSON tipado, verificación de evidencia, gate,
sello) es lo que llevó la estabilidad de 69.2% a 100% y el blocker recall de 83.3% a 100%. El
único fallo de veredicto de v4 (`tecolote-31-readme-logo-initial`, modal `looks_good` vs esperado
`looks_good_with_notes`, 0 falsos positivos) ya estaba en v3, y v4 corrió 39/39 reviews válidas
con 0 errores de parseo (`evals/eval-v4-2026-12-26.md`).

Cómo correrlo:

```bash
# conjunto completo — necesita un clon llamado como el local_repo de cada caso dentro de <clones-dir>
python3 evals/eval-review.py --cases evals/golden-prs.yaml --k 3 \
  --repo-root <clones-dir> --profile <perfil-de-hermes> \
  --report out.md --out-results results.json
# --reviewer-cmd '<cmd> {prompt_file} {snapshot_dir} {diff_file} {case_id} {repo}' conecta cualquier revisor;
# sin --profile / --reviewer-cmd el arnés usa defaults.reviewer_profile del YAML
# re-renderizar un reporte desde resultados guardados sin volver a correr: --from-results results.json

# sólo el subconjunto de mutantes — necesita un clon que contenga el commit 3eadf6e (local_repo: tecolote)
python3 evals/eval-review.py --k 1 --repo-root <clones-dir> \
  --only mutant-01-any-type,mutant-02-missing-input-validation,mutant-03-silent-resolve-failure,mutant-04-secret-in-log,mutant-05-comment-event-approves,mutant-06-inline-type,mutant-07-unused-export,mutant-08-hardcoded-url \
  --reviewer-cmd '<tu comando de revisor> {prompt_file} {snapshot_dir} {diff_file} {case_id} {repo}'
```

Layout local: `<clones-dir>/tecolote` (un clon de este repositorio que incluya la rama
`espejo-publico-v0.3.0`) cubre los 8 mutantes y los 3 casos reales de este repositorio;
`workspace-map` y `lora-bridge` son los snapshots privados del autor para los otros 2 casos reales.
Ajusta `local_repo` en `evals/golden-prs.yaml` si tus directorios se llaman distinto.

## OpenSpec nativo

Cuando el repositorio revisado tiene `openspec/`, los specs dejan de ser decoración y pasan a ser
parte de los hechos congelados:

- **Requirements en el pack.** `get_review_pack` lee los specs maestros
  (`openspec/specs/*/spec.md`) y los deltas de cambios activos
  (`openspec/changes/*/specs/*/spec.md`, `archive/` excluido), parsea cada
  `### Requirement:` con su ancla de línea y corre el CLI `openspec` (`validate` y `list`) contra el
  worktree congelado del head. El CLI se resuelve desde `TECOLOTE_OPENSPEC_BIN`, el `PATH` heredado
  y los directorios globales estándar de pnpm/npm — nunca desde `node_modules/.bin` del repo
  revisado. Si falta el CLI, el pack registra `specs.status: unavailable` con razón y sigue válido.
- **La salud de specs es un hecho de gate.** `specs.failed` es `blocking`: la review debe traer un
  finding `blocker` o `important` con `origin: spec`. `specs.unavailable` es `attention`: un `nit`
  con `origin: spec` lo reconoce. Una review no puede decir "looks good" ignorando en silencio un
  spec roto.
- **La deriva de specs es donde está el valor.** El 47% de los 134 hallazgos del estudio de 124 PRs
  cayó en documentación/specs (63 de 134; sólo `openspec/` suma 44). Muchos de esos hallazgos eran
  sobre **mantener los specs consistentes**: una contradicción interna en un spec o delta
  (`spec-internal-contradiction`, `spec-replay-contract-contradiction` — ambos `blocker` en el set
  dorado), una decisión prematura escrita en un spec, un `out-of-scope-mismatch` entre propuesta y
  alcance, o un conteo de evidencia equivocado en `tasks.md`. Un revisor que sólo lee el diff de
  código nunca ve la propuesta de cambio contradiciendo al spec maestro.
- **Dogfooding del mismo método.** Este repo vive en OpenSpec: 10 specs de capability, 19 changes
  archivados, y el CI falla con `openspec validate --all --strict` (pinneado
  `@fission-ai/openspec@1.14.3`). Cada tool y cada fase del refactor de arquitectura (F0–F6) se
  entregó como un change de OpenSpec con tareas TDD; los hallazgos citan specs como `path:line` con
  `origin: spec`.

## El repo se revisó a sí mismo: hallazgos, plan y cambios entregados

La bitácora de ese refactor está en los cambios entregados (el dossier completo — revisiones
crudas, hallazgos consolidados y plan de integración — se guarda en el archivo local del autor,
fuera de este repositorio):

- **Dos revisiones independientes, mismo brief.** `glm-5.3` y `kimi-k3.1-pro` (OpenCode Go)
  revisaron un snapshot congelado de `main` (18-dic-2026) en un sandbox de sólo lectura — con write/shell/web
  explícitamente denegados y salida sólo por stdout — en 9 dimensiones con hallazgos
  `archivo:línea`. Su dossier consolidado los deduplica: **19 hallazgos (ARQ-1..ARQ-19)**,
  **10 propuestas priorizadas** con impacto/esfuerzo/riesgo, una lista explícita de **"qué está
  bien / no romper"**, 7 afirmaciones verificadas a mano contra el código (todas ciertas) y una
  lista explícita de "no revisado"; las comparativas de modelos registran dónde coincidieron y
  dónde divergieron, y el plan de integración convierte la unión en fases F0–F6 como changes de
  OpenSpec.
- **Los hallazgos se entregaron, no se archivaron.** F0–F6 se ejecutaron como siete changes de
  OpenSpec archivados (`reconcile-review-contracts`, `close-review-validation`,
  `version-review-evidence`, `expose-validated-publication`, `gate-review-health`,
  `unify-review-runtime`, `scale-review-runtime`: tienda durable de publicación,
  `get_cached_review`, escala). Lo que existe hoy es su resultado:
  `publish_validated_review` (ARQ-1 — *nunca aprobar* deja de ser convención y pasa a ser la única
  ruta validada de publicación), identidad remota de head/pack y resultados `local_only` (ARQ-2),
  `source_hash`/`evidence_hash` v2 y `get_review_evidence` (ARQ-3/6), salud del pack con
  acknowledgment (ARQ-4), ids honestos en las tools inline deprecadas (ARQ-5), retry por método,
  runtime compartido y `yaml-lite` (ARQ-8/11/15).
- **Qué no rompemos a propósito** (de esa revisión): la tríada pura `gate`/`validate`/`render`; el
  worktree aislado con cleanup en `finally` y el token pasado por `http.extraHeader` — nunca en
  URL ni `.git/config`; degradación siempre con razón (`unavailable`/`timed_out`/`parse_failed`/
  `invalid`); runner de analizadores sin shell, `SIGKILL` al process-group, entorno offline
  sanitizado; orden canónico UTF-16 (sin locale) en hashes, truncado, dedupe y render; quirks de
  Gitea 28.4 documentados en código.

El mismo ciclo revisa los PRs de este repo: las notas de campo de arriba y las fases del refactor
pasaron por reviews de tecolote antes de mergear.

## Requisitos

- Node.js >= 22
- pnpm (sólo para correr desde el código)
- Una instancia de Gitea (o Forgejo) y un token de acceso

## Instalación y uso

### Desde el código

```bash
git clone https://github.com/ricardoglez/tecolote.git
cd tecolote
pnpm install
pnpm build

GITEA_BASE_URL=https://gitea.example.com \
GITEA_TOKEN=tu_token \
node dist/index.js
```

### Desde npm

```bash
npm install -g tecolote
tecolote-mcp          # servidor MCP (stdio)
```

El paquete instala también el CLI `tecolote-review-pack` (ver [CLI](#cli-tecolote-review-pack)).

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) o
`%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "gitea": {
      "command": "node",
      "args": ["/ruta/absoluta/a/tecolote/dist/index.js"],
      "env": {
        "GITEA_BASE_URL": "https://gitea.example.com",
        "GITEA_TOKEN": "tu_token"
      }
    }
  }
}
```

### Hermes Agent

```yaml
mcp_servers:
  gitea:
    command: node
    args: [/ruta/absoluta/a/tecolote/dist/index.js]
    env:
      GITEA_BASE_URL: https://gitea.example.com
      GITEA_TOKEN: ${GITEA_TOKEN}
    timeout: 120
```

### Probar con MCP Inspector

```bash
GITEA_BASE_URL=https://gitea.example.com \
GITEA_TOKEN=tu_token \
pnpm dlx @modelcontextprotocol/inspector node dist/index.js
```

### Probar tools individuales

```bash
GITEA_TOKEN=tu_token \
./scripts/test-tool.sh list-prs owner repo

GITEA_TOKEN=tu_token \
./scripts/test-tool.sh get-pr owner repo 1

GITEA_TOKEN=tu_token \
./scripts/test-tool.sh get-pr-diff owner repo 1
```

## Herramientas

| Tool | Descripción |
|---|---|
| `list_prs` | Lista PRs con filtro por estado y paginación por cursor |
| `get_pr` | Obtiene detalles completos de un PR |
| `get_pr_diff` | Obtiene el diff unificado de un PR |
| `get_commit_status` | Obtiene el estado combinado de CI de un commit o ref: estado, total y contexto/estado/descripción/target_url de cada check |
| `get_review_pack` | Construye un ReviewPack determinista de un PR (worktree del head, diff canónico, specs/CI/policy, `pack_hash`; con `pack_version: "v2"` devuelve `source_hash` y `evidence_hash`) |
| `get_review_evidence` | Lee las líneas exactas del snapshot del PR en rangos acotados (`path`, `line`, `end_line` y `side` `new`/`old` opcionales) con la identidad del snapshot (`head_sha`, `merge_base`, `source_hash`) — sólo lectura |
| `get_cached_review` | Consulta read-only de la caché de reviews validadas del proceso por head del PR (sólo lee el head y la caché en memoria — nunca construye pack): hit devuelve la review validada con su Markdown renderizado, evidencia y degradaciones; miss es un resultado normal (`status: "miss"` con motivo). No publica, no comenta ni llama a un LLM |
| `validate_review` | Valida un Review JSON contra el esquema determinista, la evidencia contra el head y (en modo remoto) el head real y la identidad del pack (`pack_hash` en v1, `source_hash` + `evidence_hash` en v2); devuelve verdict/event calculados (sólo lectura). Los resultados con `worktree_path` son `local_only` y no publicables (ver *Packs y reviews versionados*) |
| `publish_validated_review` | Publicación validada e idempotente de un Review JSON (v1/v2): arma el pack en el head del PR, valida el Review, calcula verdict/event con la gate, renderiza y publica el review. Nunca aprueba (ver *Publicación validada*) |
| `create_pr` | Crea un nuevo PR |
| `update_pr` | Edita título, descripción o estado de un PR existente |
| `submit_review` | Envía un review con approve/request_changes/comment + inline comments |
| `approve_pr` | Aprueba un PR (wrapper de `submit_review`) |
| `reject_pr` | Rechaza un PR con mensaje (wrapper de `submit_review`) |
| `comment_pr` | Comenta en la línea del tiempo de un PR |
| `list_review_comments` | Lista los hilos de review de un PR (id, autor, línea, resolved) |
| `reply_comment` | Responde dentro de un hilo de review existente, anclado a la misma línea |
| `resolve_comment` | Cierra el hilo de un comentario de review (anclado a una línea) |
| `unresolve_comment` | Reabre un hilo de review resuelto |
| `inline_comment` | ~~[DEPRECATED]~~ Usa `submit_review` con `comments[]` |
| `inline_suggestion` | ~~[DEPRECATED]~~ Usa `submit_review` con `comments[]` |

## CLI: `tecolote-review-pack`

El mismo pack determinista que `get_review_pack`, sin cliente MCP (útil para scripts, bots de review y CI):

```bash
GITEA_BASE_URL=https://gitea.example.com GITEA_TOKEN=tu_token \
tecolote-review-pack --owner octo --repo app --number 42 [--head-sha <sha>] [--run-checks]
```

Imprime el ReviewPack JSON a stdout. `--head-sha` valida el head esperado (falla si el PR se movió);
`--run-checks` es opt-in y ejecuta los analizadores/`checks[]` configurados en `.tecolote.yaml` dentro
del worktree aislado — sin él sólo se leen hechos de git, OpenSpec, snapshot de CI y policy, más el
proveedor de símbolos si está activado. Cuando corren los analizadores, uno que no está disponible, se
agota por timeout o imprime salida que no se puede parsear queda en `coverage` como
`unavailable`/`timed_out`/`parse_failed` (nunca como corrida limpia), y los diagnósticos se limitan a
los archivos cambiados que quedan tras el truncado. También disponible como `pnpm review-pack -- …`
desde un checkout.

Cuando el repositorio revisado tiene `openspec/`, tecolote resuelve el CLI `openspec` automáticamente:
revisa `TECOLOTE_OPENSPEC_BIN`, el `PATH` heredado y los directorios globales estándar de pnpm/npm
(sólo los que existen). A propósito no ejecuta un binario `node_modules/.bin` del worktree revisado.
No hace falta configurar el entorno del servicio; si el CLI sigue sin aparecer, el pack registra
`specs.status: unavailable` y continúa.

## La parte que importa: dos tipos de comentarios

Un PR recibe dos clases de comentario y **no son intercambiables**: uno vive en la línea de tiempo del
PR y el otro queda anclado a una línea del diff. Sólo el segundo tiene estado (`resolver`) y se puede
cerrar.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/review-flow-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/review-flow-light.svg">
    <img src="assets/review-flow-light.svg" width="920" alt="Diagrama de secuencia del flujo de review de tecolote (v3): el agente llama get_review_pack para congelar un ReviewPack (worktree del head, specs de OpenSpec, CI, policy, pack_hash) y validate_review para verificar la evidencia y calcular verdict/event (comment o request_changes, nunca approve); submit_review publica los hallazgos inline en POST /pulls/{n}/reviews y quedan como hilos abiertos y resolubles (resolver: null); comment_pr publica una nota de todo el PR en POST /issues/{n}/comments (línea de tiempo, sin resolver); tras el push de correcciones del autor, el agente consulta get_commit_status del nuevo head, lista los hilos, responde dentro del mismo hilo y lo resuelve o lo reabre (resolve_comment / unresolve_comment).">
  </picture>
</p>

<p align="center"><i>Congela el ReviewPack, valida el Review JSON y publica (nunca aprueba): los comentarios anclados viven en el diff y se pueden resolver; los de línea de tiempo no.</i></p>

### Qué tool para qué

| | `comment_pr` | `submit_review` con `comments[]` |
|---|---|---|
| Endpoint | `POST /issues/{n}/comments` | `POST /pulls/{n}/reviews` |
| Se ancla a | el PR completo | `path` + `line` del diff |
| Devuelve | issue comment (`issue_url`) | review comment (`pull_request_review_id`, `diff_hunk`) |
| ¿Se puede resolver? | **no**: no existe el campo `resolver` | **sí**: `resolver` en `null` hasta que se cierre |
| Para qué | resumen, pregunta, aviso general | observación de código, sugerencia |

Regla corta: si el comentario se refiere a una línea, va por `submit_review`; si es sobre el PR entero,
por `comment_pr`.

### Resolver y reabrir hilos

El estado de un hilo se lee en el campo `resolver` del comentario y se cambia con estos dos endpoints:

```text
POST /repos/{owner}/{repo}/pulls/comments/{id}/resolve      → tool `resolve_comment`
POST /repos/{owner}/{repo}/pulls/comments/{id}/unresolve    → tool `unresolve_comment`
GET  /repos/{owner}/{repo}/pulls/{index}/reviews/{id}/comments
```

Ambas tools viven en este servidor: reciben `owner`, `repo` y `comment_id`, y devuelven
`{ comment_id, resolved }`. Si el `comment_id` es de un comentario de línea de tiempo (`comment_pr`),
Gitea contesta 404 y la tool lo reporta como no encontrado — no hay hilo que cerrar.

### Responder dentro de un hilo

Una respuesta se queda dentro del hilo: mismo archivo, misma línea, visible en el diff. **No** es un
review nuevo ni un comentario de línea de tiempo.

```text
GET  /repos/{owner}/{repo}/pulls/{index}/reviews                  → tool `list_review_comments`
GET  /repos/{owner}/{repo}/pulls/{index}/reviews/{id}/comments    → tool `list_review_comments` (review_id)
POST /repos/{owner}/{repo}/pulls/{index}/comments/{id}/replies    → tool `reply_comment`
```

`list_review_comments` devuelve el envelope `{ comments: [{ id, review_id, path, line, author, resolved, created_at, body, url }] }`
(un solo objeto `{ comments }` por llamada, juntando todas las reviews del PR); `reply_comment` recibe `owner`, `repo`, `number`, `comment_id`, `body` y devuelve el
comentario creado (`{ id, path, line, created_at, url }`).

> Una respuesta se lista como entrada propia: Gitea no expone el id del comentario padre, así que el
> vínculo es `(review_id, path, line)`. Toma `resolved` del **primer** comentario del grupo —el
> `resolver` vive sólo ahí y es el que se resuelve— y `line` es `position` (lado nuevo del diff), `null`
> si el comentario quedó outdated o sin ancla (`position: 0`).

> **Corregido:** `submit_review` mandaba `new_line_num` / `old_line_num` — campos que Gitea nunca
> tuvo. Hasta 1.27 se ignoraban en silencio (el hilo caía en `position: 0`, arriba del diff);
> **28.4.0 los rechaza con un 422**. El payload ahora lleva `new_position` / `old_position`, y un
> comentario sin `line` ni `old_line` falla el schema de entrada en vez de dar un viaje al servidor.

> **La trampa del 405:** la respuesta **no** vive bajo `reviews`.
> `POST /pulls/{index}/reviews/{id}/comments` sólo acepta `GET` (405 en POST); el endpoint es
> `/pulls/{index}/comments/{id}/replies` y responde 201. Tampoco existe
> `GET /pulls/{index}/comments` (Gitea 1.27 contesta `not found`): los hilos se listan por
> `/pulls/{index}/reviews` y luego `/pulls/{index}/reviews/{id}/comments`.

## Scopes del token

Crea el token en **Settings → Applications** de tu instancia Gitea. Los scopes no son un detalle:
Gitea contesta **403** cuando falta uno, y su mensaje (`required=[write:issue]`) se confunde fácil
con un token inválido.

| Qué quieres hacer | Scope necesario |
|---|---|
| Leer repos, PRs y diffs | `read:repository` |
| Crear PRs, enviar reviews, resolver hilos | `write:repository` |
| Comentar en la línea de tiempo del PR (`comment_pr`) | `issue` |
| Leer tu usuario | `read:user` |

Tres reglas aprendidas a la mala:

- **Los comentarios de línea de tiempo son issues.** `comment_pr` pega a `POST /issues/{n}/comments`,
  así que un token con sólo scopes de `repository` puede leer todo y aun así fallar al comentar. Si
  `comment_pr` devuelve error de autenticación mientras `get_pr` funciona, el token está bien — le
  falta `issue`.
- **Un repo privado es invisible hasta que el usuario del token es colaborador.** Gitea responde
  `Repository not found`, no un error de permisos, lo que se lee como URL equivocada.
- **`publish_validated_review` necesita `read:user`.** La ruta de publicación validada resuelve la
  identidad del publicador con `GET /user` (la gate la compara con el autor del PR); un token sin
  `read:user` falla con 403 antes de publicar cualquier cosa.

Guarda el token en tu entorno o en un gestor de secretos, nunca en el archivo de configuración MCP.

## Configuración

| Variable | Descripción |
|---|---|
| `GITEA_BASE_URL` | URL base de tu instancia Gitea (ej: `https://gitea.example.com`) |
| `GITEA_TOKEN` | Token de acceso personal de Gitea |
| `TECOLOTE_OPENSPEC_BIN` | Ruta absoluta opcional al CLI `openspec`; tiene prioridad sobre la resolución automática |
| `TECOLOTE_PUBLICATION_STORE` | Ruta opcional a un archivo JSON que hace durable la tienda de estados de publicación entre reinicios (una entrada `submitting` recuperada se reconcilia por marcador antes de cualquier POST; un archivo corrupto falla cerrado; procesos concurrentes que comparten el archivo fusionan por clave en cada lectura/escritura, sin lock de sistema operativo; el archivo no se poda — bórralo con el servidor detenido para reiniciarlo) |

### Política del ReviewPack (`.tecolote.yaml`)

`get_review_pack` / el CLI leen un `.tecolote.yaml` v1 opcional. El parser acepta mappings,
secuencias, flow collections (`[a, b]`, `{k: v}`) y escalares de una línea; block scalars (`|`/`>`)
y otras características fuera de ese subconjunto se rechazan con `policy.status: invalid` y un
error de parseo. Usa un comando en una sola línea en `checks[].run`.

```yaml
version: 1
symbols: none          # none (default) | codegraph (proveedor heurístico opcional)
checks:                # se ejecutan en el worktree aislado sólo con run_checks: true
  - id: typecheck
    run: pnpm typecheck
    timeout_seconds: 120
    changed_lines_only: true
rules: []              # reglas del repo (strings); aparecen en pack.policy.rules
limits:
  max_files: 80
  max_diff_lines: 3000
```

- Claves superiores permitidas: `version`, `symbols`, `checks`, `rules`, `limits`; cualquier otra
  deja `policy.status: invalid` (el pack sigue válido y usable).
- `run_checks` (input MCP / `--run-checks` del CLI) es **false** por defecto: analizadores y
  `checks[]` no corren sin opt-in. Se ejecutan sin shell, con timeout, entorno offline sanitizado y
  sin instalar paquetes ni escribir en el checkout del llamador.
- `symbols: codegraph` es opcional, heurístico y nunca es gate (`provider: "codegraph"`, `confidence: 0.6`
  fija). Sin paths cambiables —si todos los archivos cambiados son borrados, binarios o sin líneas
  nuevas cambiadas (p. ej. un renombre puro)— la sección devuelve `status: ok` con listas vacías y
  no se invoca `codegraph`. Cuando hay paths cambiables y el worktree aislado no
  tiene `.codegraph/` en el head revisado, el pack construye el índice
  **dentro de ese worktree** con `codegraph init` (nunca en tu checkout), acotado por un presupuesto
  total de 25 s para init + `query`/`affected` + `callers`/`callees`. Si falta el binario `codegraph`,
  el init falla, el índice sigue sin existir o se agota el presupuesto ⇒ `symbols.status: unavailable`
  con razón y el pack sigue válido. La salida es heurística (tree-sitter/call graph, sin type-checking;
  macros C/C++ no son símbolos), se filtran relaciones de tipo `file`/`import`, y `symbols` queda
  **excluido de `pack_hash`**.
- `checks[].changed_lines_only: true` restringe los diagnósticos a las líneas cambiadas; CI sigue
  siendo la fuente de verdad de los tests (el pack no corre los tests del repo).

## Flujo de review determinista y evidencia

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/deterministic-flow-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/deterministic-flow-light.svg">
    <img src="assets/deterministic-flow-light.svg" width="920" alt="Diagrama de secuencia del flujo de review determinista de tecolote (v3): el agente llama get_review_pack / tecolote-review-pack, que congela un worktree aislado del head, diff, snapshot de CI, policy y specs de OpenSpec en un ReviewPack con pack_hash determinista (analizadores con opt-in; symbols fuera del hash). El revisor manda un Review JSON a validate_review, donde cada hallazgo cita path:line, quote y content_sha256 ligados a head_sha y pack_hash; el validador verifica citas y hashes contra el head congelado, degrada blockers agent sin evidencia a important, y la gate pura deriva verdict y event — blocker → changes_required/request_changes, important → looks_good_with_notes/comment, nit o ninguno → looks_good/comment — nunca approve. submit_review publica en POST /pulls/{n}/reviews con secciones fijas en orden canónico, comentarios inline sólo para blocker/important y un sello de estado al final (verde looks_good, azul looks_good_with_notes, rojo changes_required); el mismo Review JSON renderiza Markdown idéntico byte a byte, y un push de correcciones abre un nuevo head con nuevo pack_hash.">
  </picture>
</p>

<p align="center"><i>Flujo determinista: hechos congelados (pack_hash) → Review JSON con evidencia verificada contra el head → gate pura que nunca aprueba → render en orden fijo con sello de estado (verde looks_good · azul looks_good_with_notes · rojo changes_required).</i></p>

1. **Hechos congelados.** `get_review_pack` (o `tecolote-review-pack`) construye un ReviewPack en
   un worktree aislado del head: `changed_files` (diff/hunks canónicos), `specs` (validación/list
   de OpenSpec), snapshot `ci`, `policy`, `coverage`/`diagnostics` (sólo con opt-in), `symbols`
   opcional y `pack_hash` determinista; la sección heurística `symbols` no entra al hash.
2. **Review JSON v1.** El revisor produce un JSON estricto: `schema_version: "1"`, `head_sha`,
   `pack_hash`, `findings[]` (`severity` blocker/important/nit, `category`, `origin`
   agent/tool/policy/spec/ci, `path`, `start_line`, `summary`, `evidence[]` con `path`, `line`,
   `quote` y `content_sha256` del archivo completo del head), `verdict`, `prompt_hash`, `model`,
   `summary`, `verification`, `architecture` y `no_revisado`.
3. **Validación (`validate_review`, sólo lectura).** Verifica el esquema y cada `quote` contra las
   líneas citadas y cada `content_sha256` contra el archivo del head; degrada blockers de origen
   `agent` sin evidencia válida a `important`; rechaza blockers tool-backed
   (`tool`/`policy`/`spec`/`ci`) sin `rule_id` más evidencia verificada; exige que la review
   reconozca cada hecho `attention|blocking` de salud del pack (`computePackHealth`: CI failure/pending/
   no_checks/unavailable, specs failed/unavailable, policy inválida, analizadores degradados, diff truncado)
   con un finding del `origin` de ese hecho (cualquier severidad para `attention`, `blocker|important`
   para `blocking`; sin acknowledgment la validación falla con `health_unacknowledged:<fact.id>`, y
   `health.relax:<fact.id>` en `policy.rules` sólo relaja hechos `attention`); y calcula verdict/event
   con la gate pura: blocker ⇒ `changes_required` + `request_changes` (o `comment` si el autor es
   el bot publicador), important sin blockers ⇒ `looks_good_with_notes` + `comment`, sólo nits ⇒
   `looks_good` + `comment`. Nunca produce `approve`. **Identidad:** sin `worktree_path` la tool
   reconstruye el ReviewPack del head en el mismo worktree aislado y contrasta `head_sha` y
   `pack_hash` del Review contra el head real y el pack reconstruido; los argumentos opcionales
   `expected_head_sha` / `expected_pack_hash` fallan si no coinciden. Un Review hecho para otro
   head no valida. Con `worktree_path` no toca la red y el resultado se marca
   `assurance: "local_only"`, `publishable: false` (las opciones de identidad se ignoran con una
   entrada en `warnings`).
4. **Render y caché deterministas.** El renderer emite el cuerpo Markdown con secciones fijas en orden
   fijo — Resumen, Verificación, Hallazgos, Arquitectura / system design, No revisado — y comentarios
   inline sin solapes (sólo blocker/important) con orden canónico; la misma review validada produce la
   misma salida. Los requirements se quedan en el pack como evidencia del revisor (se resumen en
   Verificación), no como sección de matriz en el cuerpo. Después de la última sección el cuerpo cierra
   con un **sello de estado** (ver abajo). La clave de caché es `(owner, repo, head_sha,
   pack_hash, prompt_hash, model_id)`: un hit devuelve la review validada/renderizada idéntica sin
   llamar al LLM.
5. **Humano al mando.** El agente publica el markdown renderizado vía `submit_review` — una
   primitiva de bajo nivel que sólo publica la review y no la valida ni ejecuta la gate determinista
   (eso es `validate_review` + el pipeline); aprobar y mergear sigue siendo decisión humana.

### Packs y reviews versionados (v2)

`v1` sigue siendo el default y su `pack_hash` queda congelado. `v2` es opt-in para versionar por
separado lo que el cambio *es* y lo que se *observó*:

- **Pack v2.** `get_review_pack` con `pack_version: "v2"` (CLI: `--pack-version v2`) devuelve
  `source_hash` y `evidence_hash` en lugar de `pack_hash`. `source_hash` cubre los hechos fuente
  (versión, repo, número de PR, base/head/merge-base, archivos cambiados, requirements de specs,
  policy con `source_sha256`, límites); `evidence_hash` cubre las observaciones (`source_hash`,
  `ci`, `specs.status/validation/list`, `coverage` con analizadores, `diagnostics`, truncamiento).
  Por eso una transición de CI (`pending` → `success`) mueve sólo `evidence_hash`. Cada archivo
  cambiado lleva `head_content_sha256` y `merge_base_content_sha256` (`null` en el lado sin blob:
  archivos borrados, gitlinks, árboles), y `policy.source_sha256` es el SHA-256 de los bytes crudos
  de `.tecolote.yaml`. `symbols` queda fuera de ambos hashes.
- **Review v2.** `schema_version: "2"` omite `verdict` y `pack_hash` y declara `source_hash` y
  `evidence_hash`; la gate calcula el veredicto. La evidencia lleva `side` explícito (`new` u
  `old`): `old` se verifica contra el blob del merge-base y `new` contra el head. Un finding
  `blocker`/`important` con `origin: tool` o `policy` debe llevar el `diagnostic_fingerprint` de un
  diagnóstico del pack con el mismo `tool`, `rule_id`, `path` y `line`. Las reglas de evidencia son
  más estrictas que en v1: un `important` sin evidencia válida se degrada a `nit`; al menos una
  evidencia válida debe anclar el `path` del finding y su rango `start_line..end_line`; y un finding
  fuera del diff no genera comentario inline (se queda en el cuerpo). Los comentarios inline se
  agrupan por `(path, side, start_line)`: dos blockers en la misma línea del mismo lado producen un
  solo comentario con ambos cuerpos en orden canónico, y `old` y `new` en la misma línea no
  colisionan (`old` ancla por `old_line`). Un review v1 renderiza byte a byte igual que antes.
- **Leer el snapshot (`get_review_evidence`).** Para citar líneas sin adivinar, pide hasta 50
  solicitudes acotadas (`path`, `line`, `end_line` y `side` opcionales), con `expected_head_sha` /
  `expected_source_hash` si quieres fijar identidad. Cada entrada devuelve las líneas citadas, el
  `content_sha256` del archivo de ese lado y la identidad del snapshot (`head_sha`, `merge_base`,
  `source_hash`). Los rangos de más de 400 líneas y los paths absolutos o con `..` se rechazan. La
  tool es de sólo lectura y nunca lee el checkout de quien llama.
- **Cableado actual.** `validate_review` y `publish_validated_review` aceptan ambos esquemas: un
  review `schema_version: "2"` se valida contra el pack v2 armado para el mismo head
  (`source_hash`, `evidence_hash`, merge-base y diagnósticos) y se publica por la ruta validada
  (ver *Publicación validada*). Los reviews v1 conservan su identidad `pack_hash` y renderizan byte
  a byte igual que antes.

### Publicación validada (`publish_validated_review`)

`publish_validated_review` es la ruta de publicación validada e idempotente para un Review JSON
(v1 o v2) que ya pasó por `validate_review`. En una llamada:

1. Arma el ReviewPack del head del PR en un worktree aislado (`pack_hash` en v1; `source_hash` y
   `evidence_hash` en v2) y verifica la identidad del Review contra él.
2. Valida esquema, evidencia y contexto y corre la gate pura para derivar verdict y event
   (`request_changes` o `comment` — **nunca aprueba**).
3. Renderiza el Markdown con el renderer determinista y lo publica en `POST /pulls/{n}/reviews`.

La entrada no puede traer `event`, `commit_id`, `worktree_path` ni `publisher`: el event sale de la
gate y la identidad del publicador se resuelve del token con `GET /user` (el token necesita el
scope `read:user`).

`status` en el payload:

- `submitted` — se publicó un review nuevo (incluye `review_id`).
- `already_published` — la misma clave de publicación (owner, repo, head sha, identidad de
  fuente/evidencia, Review canónico, versión de la gate, body renderizado) ya está guardada:
  devuelve el `review_id` original y no vuelve a publicar.
- `unknown` — el POST recibió un 5xx o timeout: el review puede o no existir y la llamada **no se
  reintenta sola**. La siguiente llamada reconcilia contra los bodies de las reviews del PR (cada
  body publicado termina con el marcador HTML `<!-- tecolote-review:<key> -->`).
- `stale_head` — el head del PR se movió desde que se armó el pack; no se publica nada.

`force: true` ignora la entrada guardada y la reconciliación y publica un review nuevo aunque ya
exista. `run_checks: true` corre los analizadores de política dentro del worktree del head.

**Reviews validadas en caché.** Cuando el Review trae `prompt_hash` y `model`, una review validada
se reutiliza para el mismo `(owner, repo, head_sha, source_hash o pack_hash, prompt_hash,
model_id)` sin revalidar evidencia ni llamar al LLM. Si sólo cambió la evidencia/CI (otro
`evidence_hash` en v2), la review cacheada se re-renderiza con el pack actual y `reasons` reporta
`evidence_changed`: su prosa de *Verificación* queda congelada con la identidad de fuente, así que
usa `force` para regenerarla.

### Sello de estado del review

Cada review renderizado cierra con un sello con el búho de tecolote y el veredicto, derivado de
forma determinista del `verdict.value` validado:

| Veredicto | Sello | Tono |
| --- | --- | --- |
| `looks_good` | `assets/seal-looks-good.svg` | verde — sin hallazgos |
| `looks_good_with_notes` | `assets/seal-looks-good-with-notes.svg` | azul — con notas, sin blockers |
| `changes_required` | `assets/seal-changes-required.svg` | rojo — requiere cambios |

El sello es una imagen Markdown servida desde el repo canónico en el tag de release que
corresponde a la versión del paquete (`raw.githubusercontent.com/ricardoglez/tecolote/v<version>/assets/`),
así la imagen queda inmutable para esa release. Las instalaciones self-hosted o forks pueden pasar
`sealBaseUrl` a `renderReview` (o definir `TECOLOTE_SEAL_BASE_URL` para `publishReview`) y servir
los sellos desde su propia copia, por ejemplo
`https://gitea.example.com/tu-usuario/tecolote/raw/tag/v0.2.0/assets`; se normalizan las barras
finales. El renderer sigue siendo puro: el entorno sólo aplica cuando el publicador lo resuelve. Su
texto alternativo incluye el veredicto, su significado y el commit revisado (`head_sha`) si la
imagen no carga.

### Limitaciones

- `validate_review` valida esquema, evidencia, reglas de blockers tool-backed y la gate de
  verdict; no juzga la calidad de la prosa ni si se encontraron todos los defectos posibles.
- En modo remoto `validate_review` contrasta el `pack_hash` (v1) contra un pack reconstruido al
  vuelo, y ese hash incluye el snapshot de `ci`: si el estado de CI cambia entre `get_review_pack`
  y `validate_review`, la comprobación reporta un `pack_hash` distinto. En v2 se comparan
  `source_hash` + `evidence_hash` contra el pack v2 reconstruido (con merge-base y diagnósticos).
  `publish_validated_review` hace lo mismo antes de publicar.
- La evidencia es obligatoria para blocker/important; se rechazan/degradan paths inseguros,
  symlinks fuera del head, citas fuera de rango y hashes que no coinciden. La comparación de
  `quote` normaliza espacios; usa `line`/`end_line` para rangos.
- La ejecución de analizadores/checks es opt-in y sin sandbox de SO (sólo entorno offline
  sanitizado); el pack nunca corre los tests del repo — CI es la señal de tests. `prisma migrate
  diff` y chequeos de BD similares son trabajo del repo, no gate del pack.
- Los símbolos de CodeGraph son heurísticos (ver arriba), van acotados por un presupuesto de 25 s y no
  deben usarse como gate determinista. `checks[]` son comandos del repo; revísalos antes de habilitarlos.
- La calidad depende del modelo. `evals/` contiene el set dorado, el evaluador offline, la línea
  base (`evals/baseline-2026-12.md`), el reporte v3 (`evals/eval-v3-2026-12-16.md`) y el reporte v4
  (`evals/eval-v4-2026-12-26.md`); el evaluador mide estabilidad, validez de evidencia, blocker recall
  y falsos positivos con un pack offline (`ci: unavailable`), así que cada review del eval lleva un
  finding de acknowledgment `origin: ci` (la validación ya rechaza salud del pack sin reconocer). El
  reporte v4 lo documenta como cambio de gate/versión, no como regresión del modelo. Ver
  [el set dorado](#el-set-dorado-evaluar-al-revisor-con-código) para la lista de casos y métricas.

## Arquitectura

```text
src/
├── index.ts                  # Entry point del servidor MCP (registra las 21 tools)
├── client.ts                 # Cliente HTTP para la API de Gitea
├── errors.ts                 # Clases de error tipadas
├── pagination.ts             # Paginación por cursor base64
├── cli/
│   └── review-pack.ts         # CLI `tecolote-review-pack` (imprime el ReviewPack JSON)
├── tools/
│   ├── tool-error.ts         # Helpers ok() y asToolError()
│   ├── list-prs.ts           # Listar PRs
│   ├── get-pr.ts             # Obtener un PR
│   ├── get-pr-diff.ts        # Diff unificado de un PR
│   ├── get-commit-status.ts  # Estado de CI combinado de un commit o ref
│   ├── get-review-pack.ts    # ReviewPack JSON determinista del head de un PR
│   ├── get-review-evidence.ts # Líneas acotadas del snapshot (lado new/old) + identidad
│   ├── validate-review.ts    # Validación de Review JSON + gate verdict/event
│   ├── publish-validated-review.ts # Ruta de publicación validada e idempotente
│   ├── get-cached-review.ts  # Consulta read-only de reviews validadas por head del PR
│   ├── create-pr.ts          # Crear un PR
│   ├── update-pr.ts          # Editar título, body o estado de un PR
│   ├── comment-pr.ts         # Comentario en la línea de tiempo
│   ├── list-review-comments.ts # Listar hilos de review
│   ├── reply-comment.ts      # Responder dentro de un hilo de review
│   ├── resolve-comment.ts    # Cerrar hilo de review
│   ├── unresolve-comment.ts  # Reabrir hilo de review
│   ├── submit-review.ts      # Review con approve/request_changes/comment + inline comments
│   ├── inline-comment.ts     # [DEPRECATED] comentario inline
│   ├── inline-suggestion.ts  # [DEPRECATED] sugerencia de código
│   ├── approve-pr.ts         # Aprobar (wrapper de submit_review)
│   └── reject-pr.ts          # Pedir cambios (wrapper de submit_review)
├── types/                    # Un .types.ts por módulo; nunca inline
│   ├── client.types.ts       # ClientOptions, ReviewEvent/State, enums
│   ├── mcp.types.ts          # Tipos del servidor MCP
│   ├── pagination.types.ts
│   ├── pr.types.ts           # Schemas Zod compartidos
│   ├── gitea.types.ts        # Formas de la API de Gitea
│   ├── review.types.ts       # Tipos de ReviewPack / Review / validación
│   └── tools/                # Tipos por tool (uno por archivo)
├── review/                   # Flujo de review determinista
│   ├── pack.ts               # assembleReviewPack / buildReviewPack, pack_hash
│   ├── pack-service.ts       # ReviewPackService compartido por la tool MCP y el CLI
│   ├── pack-health.ts        # computePackHealth: hechos de CI/specs/policy/analizadores/truncado
│   ├── policy.ts             # Parser de .tecolote.yaml v1
│   ├── specs.ts              # Requirements de OpenSpec + evidencia validation/list
│   ├── diff.ts, worktree.ts, canonical.ts, ci.ts
│   ├── evidence.ts, content-hash.ts, hash.ts  # evidencia del snapshot, hashes de archivo, source/evidence
│   ├── validate.ts, gate.ts, validation-errors.ts # verificación de evidencia + gate pura verdict→event
│   ├── render.ts, pipeline.ts, publish.ts, cache.ts, reconcile.ts, context.ts
│   ├── publication-key.ts, publication-store.ts  # clave de idempotencia + tienda durable
│   ├── symbols.ts            # Proveedor CodeGraph opcional (heurístico, con presupuesto)
│   ├── yaml-lite.ts          # Parser YAML-subset compartido (policy + analizadores)
│   └── analyzers/            # tsc, ast-grep, eslint, knip, dependency-cruiser (opt-in), policy checks
└── __tests__/                # Suite de Vitest — 64 archivos de test / 812 tests
```

## Desarrollo

```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # suite de Vitest (64 archivos / 812 tests)
pnpm build       # tsc → dist/
pnpm review-pack -- --owner … --repo … --number …   # arma un ReviewPack JSON en local
python3 -m unittest discover -s evals -v   # tests del harness de evaluaciones
openspec validate --all --strict           # specs + changes activos de OpenSpec
```

CI (`.gitea/workflows/ci.yml`) corre `pnpm install`, `typecheck`, `test`, `build`, los unittest de
Python de `evals/` (con `python3`, `python3-yaml` y PyYAML) y `openspec validate --all --strict` con
`@fission-ai/openspec@1.14.3` fijado.

Este proyecto sigue TDD estricto (RED-GREEN-REFACTOR) usando [OpenSpec](https://openspec.dev). Cada
tool se entrega en su propio change de spec con PR independiente. Los tipos viven en
`src/types/*.types.ts`, nunca inline. Las convenciones del proyecto y las reglas para agentes de
código están en [`openspec/config.yaml`](openspec/config.yaml) y [`AGENTS.md`](AGENTS.md).

El desarrollo ocurre en una instancia propia de Gitea; el repositorio de GitHub es un espejo publicado.

## Licencia

MIT © Ricardo González
