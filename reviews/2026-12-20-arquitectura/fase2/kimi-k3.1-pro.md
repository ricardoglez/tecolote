# Fase 2 — diseño de refactor de arquitectura de tecolote

**Alcance.** Revisión estática del worktree; no edité archivos ni ejecuté tests, build, typecheck o E2E. Las afirmaciones sobre comportamiento actual proceden del código citado. Las mejoras de rendimiento y las garantías dependientes de Gitea quedan marcadas como hipótesis hasta medirlas.

## 1. Validación de hallazgos

### 1.1 Hallazgos altos

#### ARQ-1 — Confirmado, con una precisión de alcance

La publicación segura existe y es sustantiva: `publishReview` valida, contrasta opcionalmente head/pack, renderiza y publica exclusivamente el evento calculado por la gate (`src/review/publish.ts:51-90`). Además, rechaza `approve` antes de validar (`src/review/publish.ts:12-25,42-49`).

Pero esa ruta no está registrada como tool MCP. El registro expone `get_review_pack` y `validate_review` (`src/index.ts:179-189`) y, para publicar, `submit_review` (`src/index.ts:233-237`). Éste acepta `approve` (`src/types/tools/submit-review.types.ts:44-50`) y termina llamando directamente a `client.submitReview` (`src/tools/submit-review.ts:20-41`), que envía `APPROVED` (`src/client.ts:369-399`).

Por tanto:

- **Hecho:** “never approve” es una propiedad de la gate y de `publishReview`, no del servidor MCP completo.
- **Contradicción documental:** `AGENTS.md:11-12` dice que el servidor nunca aprueba, pero la API pública sí permite hacerlo.
- **Matiz correcto del hallazgo:** mantener `submit_review.approve` fue una decisión de compatibilidad, no un descuido (`openspec/changes/archive/2026-12-16-deterministic-review/design.md:121-125`).

**Conclusión:** no hay que romper `submit_review`; hay que exponer una segunda operación, claramente diferenciada, para la cual la única ruta de publicación sea pack → validate → health/gate → render → publish.

---

#### ARQ-2 — Confirmado; exigir más argumentos no basta

La rama `worktree_path` sólo pasa directorio, autor y publisher (`src/tools/validate-review.ts:78-88`). No comprueba que el directorio sea realmente el head declarado ni que `review.head_sha` o `review.pack_hash` correspondan a algo externo al propio Review.

La rama remota sí pasa `expectedHeadSha` (`src/tools/validate-review.ts:108-116`), pero no `expectedPackHash`, aunque el validador implementa ambas comprobaciones (`src/review/validate.ts:401-413`).

El eval es efectivamente tautológico: toma `expectedHeadSha` y `expectedPackHash` del mismo Review que pretende validar (`evals/eval_tools.mjs:131-139`).

También se confirman los agravantes:

- `extractPrSummary(pr)` está fuera del `try` (`src/tools/validate-review.ts:91-107`).
- Se omite `prNumber`, eliminando el fallback `refs/pull/<n>/head` que sí soporta el worktree (`src/tools/validate-review.ts:108-110`; `src/review/worktree.ts:119-128`).

**Corrección al remedio propuesto en fase 1:** añadir `expected_head_sha` como argumento y compararlo con `review.head_sha` sólo crea otra tautología. En modo local hay que leer el HEAD real del snapshot; para publicar hay que reconstruir el contexto desde Gitea/Git. Una validación contra un directorio arbitrario debe quedar marcada como **`local_only` y no publicable**.

---

#### ARQ-3 — Confirmado

El pack contiene posiciones y rangos, pero ni texto de hunks ni hashes de contenido (`src/types/review.types.ts:115-136`). En cambio, cada evidencia exige `quote` y SHA-256 del archivo completo (`src/types/review.types.ts:491-500`), y el validador lee ese archivo del head para comprobarlos (`src/review/validate.ts:253-290`).

El worktree se elimina antes de devolver el resultado (`src/review/worktree.ts:169-178`; `src/review/pack.ts:301-347`). Tampoco existe una tool `get_head_file` o equivalente en el registro de 18 tools (`src/index.ts:153-262`). El diff crudo puede aportar algunas citas, pero no permite derivar el hash del archivo completo.

La desconexión tool-backed también es real:

- `Diagnostic` ya tiene `fingerprint` (`src/types/review.types.ts:264-275`).
- `Finding` no tiene `diagnostic_fingerprint` (`src/types/review.types.ts:502-516`).
- Un blocker tool-backed sólo necesita `rule_id` y alguna evidencia válida (`src/review/validate.ts:343-371`), no una referencia a un diagnóstico del pack.

**Hallazgo estructural adicional:** tampoco puede evidenciarse correctamente un archivo borrado. `Deleted` es un estado soportado por el pack (`src/types/review.types.ts:39-46`), pero la evidencia exige que el path exista en el head (`src/review/validate.ts:217-229`). La evidencia v2 necesita lado `new|old`, donde `old` se lea del `merge_base`.

---

#### ARQ-4 — Confirmado como limitación de producto; no como desviación del spec actual

`computeVerdict` sólo recibe severidades, autor y publisher (`src/review/gate.ts:21-25`) y decide entre `changes_required`, `looks_good_with_notes` y `looks_good` (`src/review/gate.ts:46-64`). El validador lo invoca sin pack (`src/review/validate.ts:463`).

Los analyzers devuelven `coverage` y `diagnostics`, no findings ni señales de gate (`src/review/analyzers/registry.ts:63-107`). En consecuencia, CI, OpenSpec, policy inválida, timeouts y truncado no tienen efecto propio sobre el veredicto.

**Precisión:** el spec actual también dice que una review sin findings es `looks_good` (`openspec/specs/review-verdict/spec.md:102-112`). Por tanto, el código implementa ese spec; el problema es que el contrato no representa “evidencia incompleta”. Introducir salud del pack exige un **cambio de spec y de veredictos**, no disfrazarlo de bugfix compatible.

---

#### ARQ-5 — Confirmado

`Client.inlineComment` crea una review mediante `submitReview` y devuelve `result.id` (`src/client.ts:423-439`). Ese `id` es el id de la review según el contrato de `submit_review` (`openspec/specs/submit-review/spec.md:28-41`).

Las tools deprecated lo devuelven como `{id}` de comentario (`src/tools/inline-comment.ts:22-32`; `src/tools/inline-suggestion.ts:17-27`), mientras `pr-management` exige el comment ID (`openspec/specs/pr-management/spec.md:88-109`).

El test no detecta la confusión porque inyecta `{id:456}` y repite esa misma forma en la aserción (`src/__tests__/tools/inline-comment.test.ts:18-35`).

**Conclusión:** deprecated no significa irrelevante: un consumidor puede usar ese `id` en `resolve_comment`, que sí espera un comment id. La corrección debe separar `review_id` y `comment_id` sin retirar las tools.

### 1.2 Otros hallazgos estructurales

| Hallazgo | Veredicto y evidencia |
|---|---|
| **ARQ-6 — hashes** | **Confirmado.** El payload canónico conserva `ci` (`src/review/pack.ts:101-112,234-253`), por lo que un cambio de CI modifica `pack_hash` aunque el head no cambie. Eso contradice “same head produces the same hash” (`openspec/specs/review-pack/spec.md:48-55`). La policy inválida se reduce a defaults sin conservar el documento o su hash (`src/review/policy.ts:497-512,534-550`), así que el requisito “policy content changes ⇒ hash changes” tampoco está garantizado (`openspec/specs/review-pack/spec.md:62-64`). La varianza concreta del stdout de OpenSpec entre máquinas sigue siendo **hipótesis**. |
| **ARQ-7 — evidencia y render** | **Confirmado.** Sólo los blockers reciben downgrade o exigencias específicas (`src/review/validate.ts:314-371`); un `important` sin evidencia puede llegar al renderer y producir inline (`src/review/render.ts:182-188`). README afirma evidencia para blocker/important (`README.md:379-383`) y comentarios “non-overlapping” (`README.md:346-349`); ambas promesas exceden el código. El test incluso espera dos comentarios en el mismo `(path,line)` (`src/__tests__/review-render.test.ts:67-82`). |
| **ARQ-8 — retries** | **Mecanismo confirmado.** 429 y 5xx se reintenan sin considerar el método (`src/client.ts:99-146`), y `post()` usa ese mismo pipeline (`src/client.ts:190-193`). **Hipótesis:** que un retry concreto duplique una review o reply; depende de dónde ocurrió el fallo y del comportamiento de Gitea/proxy. |
| **ARQ-10 — fan-out** | **Confirmado estructuralmente.** Sin `review_id` se pide `/reviews` sin cursor y luego se lanza un `Promise.all` por cada review con comentarios (`src/client.ts:221-247`). El límite de paginación por defecto de Gitea no fue verificado. |
| **ARQ-11/12 — analyzers** | **Confirmado.** ESLint convierte JSON inválido o no-array en `[]` (`src/review/analyzers/eslint.ts:124-140`) y después marca cobertura `ran` (`src/review/analyzers/eslint.ts:827-835`). Knip y dependency-cruiser repiten el patrón (`src/review/analyzers/knip.ts:157-176,376-384`; `src/review/analyzers/dependency-cruiser.ts:206-225,363-371`). Es alcanzable por truncado: el runner corta stdout y añade texto no-JSON (`src/review/analyzers/exec.ts:53-73`). Además, el pack trunca `changed_files` pero conserva todos los diagnostics (`src/review/pack.ts:226-249`). |
| **ARQ-13/15 — orquestación y estado** | **Confirmado dentro del repo.** MCP y CLI repiten resolución de PR, CI, source y builder (`src/tools/get-review-pack.ts:25-74`; `src/cli/review-pack.ts:119-158`). `validate_review` usa `process.env.GITEA_BASE_URL` directamente (`src/tools/validate-review.ts:105`), mientras `get_review_pack` prefiere `client.getBaseUrl()` (`src/tools/get-review-pack.ts:58-62`). La caché sólo tiene consumidores de test; su implementación es un `Map` (`src/review/cache.ts:30-60`). Cada operación crea otro clone temporal (`src/review/worktree.ts:93-104`). El watch externo no fue revisado. |
| **ARQ-14/16 — contratos y registro** | **Confirmado.** `SubmitReviewResult` de la tool es una interfaz vacía (`src/types/tools/submit-review.types.ts:53-59`). Hay dos registros independientes (`src/index.ts:153-283`) y el handler queda fuera del `try` de parseo (`src/index.ts:318-327`). Además, `pr-management` espera estados en minúsculas (`openspec/specs/pr-management/spec.md:116-137`), mientras el enum y cliente usan mayúsculas (`src/types/client.types.ts:24-30`). |

## 2. Arquitectura objetivo

### 2.1 Frontera principal

La separación importante no es “un archivo por función”, sino **qué puede decidir cada capa**:

- El **agente externo** propone findings y prosa.
- El **núcleo determinista** calcula hashes, salud, veredicto, evidencia aceptada y bytes renderizados.
- La **aplicación** resuelve el head real, orquesta snapshots y decide si una publicación es admisible.
- Los **adapters** son los únicos que conocen Gitea, Git, filesystem, procesos y persistencia.
- MCP y CLI sólo adaptan entrada/salida.

```text
                       Agente / LLM externo
                       ^                |
             pack + evidencia           | Review candidato
                       |                v
+-------------+   +----+---------------+-------------------+
| MCP stdio   |   | CLI tecolote-review-pack               |
| tools/list  |   | flags / stdout / stderr                |
+------+------+   +---------------------+------------------+
       |                                |
       +---------------+----------------+
                       v
              COMPOSITION ROOT
        env una sola vez | registry único
        serializers      | wiring de adapters
                       |
                       v
              REVIEW APPLICATION
       Commands / Queries, sin reglas de dominio
       ------------------------------------------------
       BuildPackQuery          GetEvidenceQuery
       ValidateReviewQuery     GetCachedReviewQuery
       PublishValidatedReviewCommand
                       |
          +------------+-------------+
          |                          |
          v                          v
+---------+-----------+   +----------+---------------+
| NÚCLEO PURO         |   | PORTS                   |
| canonical / hashes  |   | PullRequestReadPort     |
| diff / policy       |   | ReviewWritePort         |
| evidence rules      |   | HeadSnapshotPort        |
| health / gate       |   | AnalyzerRegistryPort    |
| validate document   |   | ReviewArtifactStore     |
| render              |   | PublicationStore        |
+---------+-----------+   +----------+---------------+
          |                          |
          | sin imports de I/O       v
          |               +----------+---------------+
          |               | INFRAESTRUCTURA          |
          |               | Gitea REST / Git         |
          |               | FS cache / process       |
          |               +--------------------------+
          |
          v
  Mismos bytes para mismas entradas;
  ningún reloj, env, red o locale.
```

### 2.2 Dueños de responsabilidad

| Componente | Es dueño de | No debe hacer |
|---|---|---|
| **Transporte MCP/CLI** | Zod/JSON Schema, parsing, serialización y traducción final con `ok()/asToolError()` | Resolver heads, calcular veredictos o leer `process.env` en tools individuales |
| **Application** | Casos de uso, orden de etapas, límites, concurrencia, recheck de head e idempotencia | Contener reglas de severidad o formatear Markdown |
| **Dominio puro** | Hash semántico, truncado, salud, gate, reglas de evidencia, dedupe y renderer | Leer archivos, llamar a Gitea, consultar reloj o variables de entorno |
| **Gitea adapter** | DTOs REST, quirks, paginación y retry por tipo de operación | Decidir si una review es válida |
| **Snapshot adapter** | Clone/fetch, lectura head/merge-base, auth y cleanup | Conservar tokens o devolver worktrees temporales sin lease |
| **Agente externo** | Narrativa y findings candidatos | Declarar salud, evento de publicación o veredicto autoritativo |

La fuente de verdad sigue siendo **Gitea + Git**. Cachés y artefactos son derivados y descartables.

### 2.3 Dónde vive el determinismo

1. `source_hash`: función pura de head, merge-base, diff, contenido referenciado y policy cruda.
2. `evidence_hash`: función pura de `source_hash` y la evidencia externa efectivamente observada.
3. `health`: función pura del pack; nunca la escribe el LLM.
4. `verdict`: función pura de findings normalizados + health + autor/publisher.
5. `render`: función pura del Review validado + health + opciones explícitas.
6. La concurrencia puede cambiar el orden de finalización, pero no el resultado: orden canónico después de cada agregación.

El `process.env.TECOLOTE_SEAL_BASE_URL` que hoy lee el publicador (`src/review/publish.ts:71-73`) se resolvería en composition root y llegaría como una opción explícita.

## 3. Patrones propuestos

| Patrón | ARQ que cierra | Qué compra | Coste y cuándo **no** usarlo |
|---|---|---|---|
| **Ports & Adapters** | ARQ-8, 13, 15 | MCP y CLI comparten casos de uso; Git/Gitea/cache se sustituyen en tests; la configuración deja de dispersarse | Más interfaces y archivos. No envolver cada función pura ni crear un port para cada llamada filesystem. |
| **Pipeline explícito por etapas + CQS** | ARQ-1, 2, 3, 4, 15 | El comando de publicación sólo acepta la salida tipada de validación; las queries no escriben en Gitea | No convertir las tools CRUD simples en pipelines ni crear bus de comandos/eventos. |
| **Composition Root + registry único de tools** | ARQ-9, 14, 15, 16 | Una sola definición contiene Zod, JSON Schema, handler y salida; un único límite captura errores | No introducir NestJS, tsyringe, inversify ni service locator. Se mantiene wiring funcional explícito. |
| **Typestate + máquina de estados de publicación** | ARQ-1, 8, 13 | TypeScript impide publicar algo no validado; los estados `ready/submitting/submitted/unknown` hacen explícito el resultado incierto de un POST | No aplicar una máquina de estados al pack, que es un cálculo sin ciclo de vida. La persistencia puede aplazarse. |
| **Content-addressed Artifact Store + Singleflight** | ARQ-6, 13 | Reuso de reviews por evidencia; una sola construcción concurrente por clave; caché descartable | No usar la caché como verdad ni cachear CI indefinidamente por head. No hace falta un repository genérico para PRs. |
| **Static Plugin Registry + Strategy para analyzers** | ARQ-11, 12 | Nuevos analyzers se añaden en una lista explícita; lifecycle, parse failures y filtrado se comparten | No cargar plugins desde el PR ni del filesystem dinámicamente. No paralelizar por defecto procesos que comparten worktree. |
| **Result types / DTOs discriminados** | ARQ-9, 12, 14 | `invalid_output`, `stale_head`, `invalid_review` y `already_published` dejan de confundirse con “lista vacía” o excepciones | Sólo para errores esperados de dominio; no reemplazar todos los errores de programación ni las excepciones tipadas del adapter HTTP. |
| **Retry Policy + idempotencia/reconciliación** | ARQ-8 | Lecturas reintentables; mutaciones sin retry ciego; la publicación gated puede reconciliar por clave y marcador | No prometer exactly-once entre un almacén local y Gitea. No reintentar automáticamente `submit_review`, `reply_comment` o `create_pr`. |

### Patrones descartados

- **Repository/UoW genérico:** no hay agregados transaccionales locales que lo justifiquen. Sólo stores específicos para artefactos y publicación.
- **Outbox/event sourcing completo:** un outbox local no hace transaccional el POST remoto. Primero reconciliación; outbox sólo si aparecen workers persistentes multi-proceso.
- **Plugin loading dinámico:** incompatible con la frontera de confianza de los analyzers.
- **Incrustar todos los archivos completos en el pack:** cerraría ARQ-3 a costa de inflar memoria, tokens y payloads. Se prefiere una query de evidencia acotada.
- **Big-bang rewrite:** el riesgo está precisamente en hash, gate y compatibilidad; la migración debe ser por vertical slices.

## 4. Diseño a nivel de contratos

Todos los tipos nuevos vivirían en `src/types/**`, no inline, conforme a `AGENTS.md:48-58`.

### 4.1 Pack y Review v2

```ts
// src/types/review.types.ts — firmas propuestas

enum PackVersion {
  V1 = 'v1',       // congelado para compatibilidad
  V2 = 'v2',
}

enum ReviewSchemaVersion {
  V1 = '1',        // validación legacy
  V2 = '2',
}

interface ReviewPackV2 extends Omit<ReviewPackPayload, 'pack_version'> {
  pack_version: PackVersion.V2;
  source_hash: string;    // estable ante cambios de CI/tooling
  evidence_hash: string;  // identifica exactamente la evidencia observada
}

interface ChangedFileV2 extends ChangedFile {
  head_content_sha256: string | null;
  merge_base_content_sha256: string | null;
}

interface ReviewPolicyV2 extends ReviewPolicy {
  source_sha256: string | null; // hash del YAML crudo; null si está ausente
}

interface ReviewV2 {
  schema_version: ReviewSchemaVersion.V2;
  head_sha: string;
  source_hash: string;
  evidence_hash: string;
  findings: FindingV2[];
  prompt_hash?: string;
  model?: string;
  summary?: string;
  verification?: string;
  architecture?: string;
  no_revisado?: string[];
  // No `verdict`: es salida calculada, no entrada del agente.
}

interface EvidenceV2 extends Evidence {
  side: 'new' | 'old'; // new=head; old=merge_base
}

interface FindingV2 extends Omit<Finding, 'evidence'> {
  evidence: EvidenceV2[];
  diagnostic_fingerprint?: string;
}
```

**Semántica de hashes:**

- `source_hash` incluye: versión canónica, repo/PR, base/head/merge-base, diff y rangos, hashes de archivos, requirements extraídos y hash de policy cruda.
- `evidence_hash` incluye `source_hash` más CI, resultados de OpenSpec, coverage, diagnostics, versiones de analyzers y truncado.
- `symbols` queda fuera de ambos: continúa siendo heurístico.
- Dos policies inválidas distintas producen distinto `source_hash`, aunque caigan en los mismos defaults.
- `pending → success` mantiene `source_hash` y cambia `evidence_hash`.

No se cambia retroactivamente el significado de `pack_hash` en v1. El spec v2 sustituye la promesa ambigua por dos garantías explícitas.

### 4.2 Salud y gate

```ts
type GateSignalEffect = 'block' | 'incomplete';

interface GateSignal {
  id: string;
  effect: GateSignalEffect;
  reason: string;
}

interface ReviewHealth {
  signals: GateSignal[];
  complete: boolean;
}

enum VerdictValueV2 {
  ChangesRequired = 'changes_required',
  Incomplete = 'incomplete',
  LooksGoodWithNotes = 'looks_good_with_notes',
  LooksGood = 'looks_good',
}

function deriveReviewHealth(pack: ReviewPackV2): ReviewHealth;

function computeVerdictV2(input: {
  findings: Array<Pick<FindingV2, 'severity'>>;
  health: ReviewHealth;
  author: string;
  publisher: string;
}): ReviewVerdict;
```

| Evidencia del pack | Señal determinista |
|---|---|
| `ci.failure` / `ci.error` | `block: ci.failed` |
| OpenSpec ejecutado con `exit_code != 0` | `block: specs.invalid` |
| `ci.pending`, `no_checks` o `unavailable` | `incomplete: ci.*` |
| OpenSpec requerido pero `unavailable`/no ejecutado | `incomplete: specs.unavailable` |
| `policy.status = invalid` | `incomplete: policy.invalid` |
| `limits.truncated = true` | `incomplete: diff.truncated` |
| Analyzer solicitado con timeout, unavailable o `invalid_output` | `incomplete: analyzer.<id>` |
| Analyzer `skipped` únicamente porque `run_checks=false` | Ninguna; mantiene el default usable |
| `symbols.unavailable` | Ninguna; nunca se convierte en gate |

Prioridad del veredicto:

1. Finding blocker o señal `block` → `changes_required`; `request_changes` salvo auto-review, que usa `comment`.
2. Sin bloqueos y alguna señal `incomplete` → `incomplete` + `comment`.
3. Sin bloqueos/incompletitud y algún `important` → `looks_good_with_notes` + `comment`.
4. Resto → `looks_good` + `comment`.

El renderer v2 añade una sección fija **“Salud de la evidencia”** y un sello `incomplete`; el renderer v1 permanece byte-compatible.

### 4.3 Reglas de evidencia v2

1. `blocker` e `important` necesitan al menos una evidencia válida.
2. Un blocker/important de agente sin evidencia válida baja a **`nit`**, no a `important`; así no reaparece como inline sin soporte.
3. Para `origin=tool|policy`, blocker e important exigen `diagnostic_fingerprint` que coincida con un diagnóstico del pack y con tool/rule/path/line.
4. CI y salud de policy los deriva el servidor; el agente no puede inventarlas como findings tool-backed.
5. Al menos una evidencia debe anclar el `path` y rango principal del finding. Puede haber evidencia adicional de otros archivos.
6. Un finding válido fuera del diff se publica sólo en el cuerpo; no se inventa un inline para él.
7. Los inline comments se agrupan por `(path, side, line)` y su cuerpo se ordena canónicamente. Esto implementa realmente “non-overlapping”.
8. La evidencia `old` se verifica contra `merge_base`, permitiendo archivos borrados y líneas del lado viejo.

### 4.4 Application y ports

```ts
// src/types/review-application.types.ts

type Result<T, E> =
  | { ok: true; value: T }
  | { ok: false; error: E };

interface ReviewApplication {
  buildPack(query: BuildPackQuery):
    Promise<Result<ReviewPackV1 | ReviewPackV2, ReviewError>>;

  getEvidence(query: GetEvidenceQuery):
    Promise<Result<EvidenceBatch, ReviewError>>;

  validate(query: ValidateReviewQuery):
    Promise<Result<ValidationReport, ReviewError>>;

  publishValidated(command: PublishValidatedReviewCommand):
    Promise<Result<PublicationResult, ReviewError>>;
}

interface HeadSnapshotPort {
  acquire(input: SnapshotRequest): Promise<HeadSnapshotLease>;
}

interface HeadSnapshotLease {
  readonly headSha: string;
  readonly mergeBase: string;
  readFile(request: ReadSnapshotFile): Promise<Readonly<SnapshotFile>>;
  dispose(): Promise<void>; // idempotente
}

interface ReviewArtifactStore {
  get(key: ReviewCacheKeyV2): Promise<ReviewCacheLookup>;
  put(key: ReviewCacheKeyV2, entry: ReviewCacheEntry): Promise<void>;
}

interface PublicationStore {
  get(key: string): Promise<PublicationRecord | null>;
  begin(record: PublicationRecord): Promise<'acquired' | 'duplicate'>;
  complete(key: string, remote: RemoteReviewRef): Promise<void>;
  markUnknown(key: string, reason: string): Promise<void>;
}
```

`createReviewApplication(deps)` sería una factory funcional. No se añaden clases ni framework DI.

### 4.5 Registry de tools y salidas tipadas

```ts
interface ToolDefinition<TArgs, TPayload> {
  name: string;
  description: string;
  inputSchema: ZodType<TArgs>;
  inputJsonSchema: unknown;
  outputSchema: ZodType<TPayload>;
  handler(args: TArgs): Promise<Result<TPayload, ToolError>>;
}
```

El adapter MCP serializa el payload y traduce errores en un único `try/catch`. Desaparecen `inputSchemasByName` y las interfaces vacías `XResult extends McpResult`.

### 4.6 Superficie MCP y CLI

| Tool/comando | Contrato objetivo |
|---|---|
| **`get_review_pack`** | Añade `pack_version: v1|v2`; v1 sigue siendo default durante la migración. Conserva `head_sha` y `run_checks`. |
| **`get_review_evidence` — nueva, read-only** | Recibe `owner/repo/number`, `head_sha`, `source_hash` y requests acotados `{path, side, line, end_line}`. Devuelve quotes, hashes y la identidad del snapshot. No devuelve archivos ilimitados. |
| **`validate_review`** | En ruta remota reconstruye pack y contrasta head + hash(es). En `worktree_path` devuelve `assurance: local_only`, `publishable: false`; puede seguir siendo útil para desarrollo/evals. |
| **`get_cached_review` — nueva, read-only** | Consulta por `(owner,repo,head_sha,evidence_hash,prompt_hash,model_id)`. Un hit permite al cliente externo saltarse el LLM; un miss es resultado normal, no error. |
| **`publish_validated_review` — nueva, mutante** | Recibe PR, Review v2 y `run_checks`; **no recibe `event`, `commit_id` ni `worktree_path`**. Reconstruye pack y snapshot, valida, deriva health/gate, renderiza y publica. Devuelve `published|already_published`, review id/state/URL, veredicto, hashes e idempotency key. |
| **`submit_review`** | Se mantiene con `approve`, `comment` y `request_changes`. La descripción pasará a decir explícitamente **“low-level, no ejecuta la deterministic review gate”**. |
| **`inline_comment` / `inline_suggestion`** | Se conservan nombres, inputs y deprecación. La salida añade `review_id` y `comment_id`. Durante compatibilidad, `id` queda documentado como alias deprecated de `review_id`, no como comment id. |
| **`approve_pr` / `reject_pr`** | Se conservan. Sus salidas quedan tipadas con `id`, `state` e `html_url`; estados UPPER_CASE, alineando specs y mocks. |
| **`list_review_comments`** | Añade cursor opaco, límite y fan-out acotado; “every review” se cumple recorriendo páginas, no con N+1 ilimitado por llamada. |
| **`tecolote-review-pack`** | Usa exactamente `BuildPackQuery`; añade `--pack-version v1|v2`. No se propone otro binario. |

Para resolver `comment_id`, el adapter debe releer los comentarios de la review creada y exigir una coincidencia única. Si no puede desambiguar, devuelve `review_id`, `comment_id: null` y un warning explícito; **no reintenta el POST**. La forma exacta de la respuesta de Gitea debe verificarse con E2E, no asumirse.

### 4.7 Publicación e idempotencia

La clave propuesta se deriva de:

```text
repo + PR + head_sha + evidence_hash
+ hash(Review v2 canónico) + gate_version + hash(render)
```

El cuerpo incluye un comentario HTML determinista:

```text
<!-- tecolote-review:<idempotency-key> -->
```

Estados:

```text
validated/rendered → ready → submitting → submitted
                            └────────────→ unknown
unknown --reconcile: marcador encontrado──→ submitted
unknown --reconcile: ausencia confirmada──→ ready
```

Un timeout/5xx durante el POST lleva a `unknown`, no a retry automático. La reconciliación busca marcador + publisher + commit antes de cualquier nuevo intento.

**Límite honesto:** una carrera entre el último recheck del head y el POST no puede eliminarse sin soporte condicional del servidor. El comando debe volver a pasar `commit_id=head_sha` y reportar el head publicado; cualquier garantía adicional de Gitea es una hipótesis a verificar.

## 5. Cambios OpenSpec necesarios

No conviene un único change masivo. Propongo esta secuencia:

1. **`close-review-validation`**
   - `review-verdict/spec.md`: head/pack esperados, `local_only`, no publicabilidad local.
   - Corrige el eval para tomar head/hash del pack y del HEAD real, no del Review.

2. **`version-review-evidence`**
   - `review-pack/spec.md`: pack v2, `source_hash`, `evidence_hash`, hashes de contenido y policy cruda.
   - Nueva capability `review-evidence/spec.md`: query de evidencia, lado old/new, fingerprints y límites.
   - `review-verdict/spec.md`: Review v2 sin veredicto declarado y reglas estrictas de evidencia.

3. **`expose-validated-publication`**
   - Nueva capability `review-publication/spec.md`: comando, estados, head stale, idempotencia y resultado `unknown`.
   - `review-verdict/spec.md`: la publicación gated consume validate + health + render.
   - `submit-review/spec.md`: se documenta como ruta low-level no gated; se conserva `approve`.

4. **`gate-review-health`**
   - `review-verdict/spec.md`: `incomplete`, matriz de señales y nueva sección/sello.
   - `review-pack/spec.md`: `invalid_output`, truncado de stdout y diagnostics limitados a archivos conservados.
   - Se actualizan evals/baseline porque CI `unavailable` dejará de poder producir un `looks_good` publicable.

5. **`reconcile-review-contracts`**
   - `pr-management/spec.md`: comment/review ids, estados UPPER_CASE y retry sólo en lecturas.
   - `submit-review/spec.md`: salidas tipadas de wrappers.
   - `review-threads/spec.md`: cursores y fan-out acotado.
   - README/AGENTS: eliminan las promesas que hoy exceden la implementación.

Cada decisión debe incluir alternativas descartadas y cada requisito escenarios de error, conforme a `openspec/config.yaml:25-43`.

## 6. Migración por fases

| Fase | Valor mínimo entregado | Verificación | Reversibilidad |
|---|---|---|---|
| **1. Cerrar identidad en validación** | `validate_review` remoto pasa head + pack reales; `extractPrSummary` entra al `try`; se pasa `prNumber`; modo local marcado no publicable; eval deja de ser tautológico | Tests de head/hash mismatch, worktree incorrecto, PR ref fallback y error MCP sin rechazo de promesa | No cambia schemas ni publicación; rollback localizado |
| **2. Vertical slice de publicación segura** | Implementar `PublishValidatedReviewCommand` y exponer `publish_validated_review` inicialmente detrás de opt-in hasta estabilizar v2 | Invalid review ⇒ cero POST; no existe input `approve`; evento = gate; body/comments = render; head movido ⇒ no publica; E2E en PR scratch | Tool aditiva; `submit_review` intacto; basta desregistrar la nueva tool |
| **3. Cerrar evidencia** | Pack/Review v2, `get_review_evidence`, fingerprints, old-side y agrupación inline | Goldens de hashes; evidencia borrada; fingerprint falso; important sin evidencia; dos findings/una ancla ⇒ un inline | v1 permanece disponible para lectura/validación legacy; v2 es opt-in |
| **4. Salud en gate** | `incomplete` y señales deterministas para CI/specs/policy/analyzers/truncado | Matriz exhaustiva de gate; goldens v1/v2; evals CI pending/failure/unavailable; renderer byte-estable | Activable por versión; no se alteran veredictos v1 legacy |
| **5. Unificar transports y analyzers** | Composition root, registry único, DTOs de salida, lifecycle común y YAML lexer compartido | Tests MCP/CLI de equivalencia; lista deliberada de tools; salida inválida nunca equivale a cero diagnostics; suite completa | Refactor interno con contratos congelados; cada adapter migra por separado |
| **6. Escala e idempotencia durable** | Singleflight, store atómico, cache lookup, bare-mirror cache, backpressure y reconciliación de publicaciones | Dos llamadas simultáneas ⇒ un build; corrupción ⇒ miss; crash antes/después de POST; límites de cola/fan-out; benchmark de repos grandes | Cache siempre descartable; fallback a clone actual; estados `unknown` reconciliables manualmente |
| **7. Higiene restante** | Paginación de reviews, campos muertos, cursores duplicados y tipos inline | Tests de contrato y typecheck | Cambios pequeños e independientes |

**Qué haría primero:** la fase 1, porque es pequeña, no exige rediseñar la superficie y evita que una Review construida contra otro pack se considere válida. En paralelo sólo prepararía los tests de caracterización de la publicación; no empezaría por mover directorios ni por introducir todos los ports.

En implementación, cada tarea debe mantener ciclos RED-GREEN-REFACTOR y la gate `typecheck → test → build → openspec validate`; este documento no afirma haber ejecutado ninguna.

## 7. Trade-offs, riesgos y escala

### Complejidad

- Habrá más DTOs y fronteras. El riesgo es crear “arquitectura de carpetas” sin garantías; por eso cada port pertenece a un caso de uso y cada patrón tiene un ARQ asociado.
- Dos versiones de pack/Review aumentan temporalmente el mantenimiento. Se limita congelando v1, sin nuevas capacidades, y retirándola sólo en un cambio mayor explícito.
- `incomplete` producirá veredictos menos optimistas. Es deliberado: hoy `looks_good` también significa “no sé CI/specs/cobertura”.
- La reconciliación añade una lectura de reviews antes de reintentar publicaciones inciertas. Es el precio de no duplicar mutaciones.

### Rendimiento

Los beneficios siguientes son **hipótesis hasta benchmark**:

- **Repos grandes:** hoy cada build hace un clone completo (`src/review/worktree.ts:93-104`) y el diff se acumula con un buffer de 64 MiB (`src/review/pack.ts:31-32,256-288`). Un bare mirror por repo, locks por repo y snapshots temporales con cleanup deberían reducir red y I/O. Después se puede hacer streaming del diff; no es requisito del primer refactor.
- **Mismo PR concurrente:** singleflight sólo deduplica ejecuciones simultáneas de la misma clave. No congela CI por head: la evidencia volátil se refresca en cada nueva operación.
- **Reviews con muchas evidencias:** memoizar `(revision,path)` evita releer/rehashear el mismo archivo; lecturas paralelas con límite y resultados reordenados por índice conservan determinismo.
- **Muchos analyzers:** mantener ejecución secuencial inicialmente. Activar concurrencia acotada sólo tras demostrar que no escriben en ubicaciones compartidas.
- **Muchos PRs:** semáforos globales y por repo, cola acotada y backpressure. No crear un clone/proceso por llamada sin límite.
- **Muchos hilos:** paginación y fan-out limitado sustituyen el `Promise.all` actual.
- **Cachés:** LRU con límite; persistencia atómica y claves por evidencia. Una caché nunca debe convertir un head viejo en verdad actual.

## 8. Qué no se toca

1. **Pureza de gate/canonical/render.** Se amplía la entrada de la gate, no se le añade I/O. Se conserva canonical JSON UTF-16 sin locale (`src/review/canonical.ts:25-35`).
2. **Renderer v1 byte a byte.** Los cambios de salud y agrupación son v2.
3. **Worktree aislado y cleanup.** Auth por entorno/`http.extraHeader`, nunca token en URL o `.git/config` (`src/review/worktree.ts:31-40,99-105,169-178`).
4. **Seguridad de analyzers.** `run_checks=false` por defecto, sin instalación, sin shell, process-group kill y entorno sanitizado (`src/review/analyzers/exec.ts:34-51,83-144`).
5. **Allowlist de policy checks y resolución segura de módulos.** El registry nuevo es estático, no una vía para cargar código del PR.
6. **Quirks Gitea 28.4.** `statuses:null`/cero checks no significa verde (`src/review/ci.ts:47-63`); `line 0` sigue mapeando a `null` (`src/tools/list-review-comments.ts:20-30`); anchors `new_position`/`old_position` se conservan (`src/client.ts:386-393`).
7. **Compatibilidad deliberada.** `submit_review.approve`, `approve_pr`, `reject_pr` y las tools inline deprecated no desaparecen.
8. **Human-in-the-loop.** La nueva ruta nunca aprueba ni mergea; la aprobación low-level existente sigue siendo una acción explícita del cliente, no una decisión de la gate.
9. **Producto dependency-light.** No framework DI ni nueva dependencia YAML: se comparte un lexer/parser del subconjunto ya soportado.
10. **stdio, ESM, Node 22 y pnpm.** No se propone HTTP/SSE ni otro runtime.
11. **Evals como métricas separadas.** Un cambio deliberado de gate se versiona y documenta; no se presenta como regresión o mejora del modelo.

### Roturas deliberadas, limitadas a v2

- El agente ya no declara `verdict`.
- `pack_hash` v1 se sustituye por `source_hash` + `evidence_hash`.
- `important` sin evidencia ya no publica inline.
- Los findings tool-backed exigen fingerprint.
- La nueva publicación no acepta `approve`, evento arbitrario, directorio local ni `commit_id` proporcionado por el cliente.
- CI/specs/cobertura incompleta puede producir `incomplete`.

Todo lo demás permanece compatible o cambia de forma aditiva y versionada.