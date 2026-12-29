## Context

Fase **F6 `scale-review-runtime`** (plan de integración local del autor (fuera del repo)), opcional y sólo tras F0–F5 verdes
(F5 mergeada: #104 `ReviewContext` + unificación tool/CLI, archivada en `2026-12-26-unify-review-runtime`).
Punto de partida en `archivo-redactor`:

- `createPublicationStore()` (`src/review/publication-store.ts`) es un `Map` en proceso; el
  pipeline (`src/review/pipeline.ts`) lo usa como `defaultStore` módulo-global. El spec vigente
  admite que un reinicio pierda el estado y pueda duplicar la clave.
- `createReviewCache()` (`src/review/cache.ts`) guarda por
  `(owner, repo, head_sha, source_hash, prompt_hash, model_id)` + `schema_version`; sólo lo
  consume el pipeline.
- No hay store durable, ni tool de consulta de caché, ni benchmark de concurrencia.
- Convenciones: sin clases salvo errores tipados, tipos en `*.types.ts`, env resuelto sólo en
  `index.ts` / `main` del CLI, fail-closed ante incertidumbre de publicación.

## Goals

- Que un estado de publicación sobreviva al reinicio del proceso: `submitted` ⇒ no-op
  `already_published`; `unknown`/`submitting` recuperados ⇒ reconciliar por marcador antes de
  cualquier POST; nunca duplicar cuando la tienda durable está activa.
- Escritura atómica a archivo y fallo cerrado ante archivo corrupto o versión desconocida.
- Consulta read-only de la caché de reviews validadas (`get_cached_review`), miss como resultado
  normal.
- Medir antes de adoptar controles de escala (semáforos, cola, mirror+LRU): sólo lo que el
  benchmark demuestre mejora.

## Non-Goals

- No persistir la caché de reviews validada (sigue en proceso; `get_cached_review` es read-only).
- No tocar el pack, la gate, el renderer ni la política de `unknown` sin retry.
- No clone parcial / `--depth` (afecta `merge-base`; evaluación aparte).
- No añadir dependencias ni cambiar el transporte (stdio).

## Decisions

### D1 — Archivo JSON atómico, no SQLite ni servicio de estado

`createDurablePublicationStore({ filePath })` mantiene el contrato `PublicationStore` y persiste un
único JSON `{ version: 1, entries: { [key]: PublicationEntry } }`. Cada mutación (`begin`,
`complete`, `markUnknown`, `markReady`) serializa y escribe a un temporal en el mismo directorio
(`.tmp-<pid>-<rand>`) seguido de `rename` (atómico en POSIX); directorio creado con
`mkdir -p` si falta. `TECOLOTE_PUBLICATION_STORE` decide la ruta en el composition root; sin la
variable se conserva el `Map` en memoria (cero escrituras a disco por defecto).

- *Alternativa considerada:* SQLite (`node:sqlite` o dependencia). **Rechazada:** dependencia o
  API experimental, esquema que migrar y ningún requisito relacional; el número de claves por
  proceso/instalación es acotado y el archivo JSON es inspeccionable y trivial de reparar.
- *Alternativa considerada:* servicio/daemon de estado (Redis, HTTP). **Rechazada:** el plan
  (I-9) prohíbe bus/daemon y el transporte es stdio por sesión; YAGNI.
- *Alternativa considerada:* durable por defecto en `~/.cache/tecolote/...`. **Rechazada:**
  escritura implícita a disco fuera de la convención (env → comportamiento) y tests/procesos sin
  permiso no deben tocar el disco; opt-in por env, documentado.
- *Alternativa considerada:* append-only log. **Rechazada:** reescribir el JSON pequeño es más
  simple y el `rename` ya da atomicidad; el log añade compactación.
- **Propiedad del archivo (review 371 F-1)**: `put` y `get` releen el archivo y fusionan por clave
  antes de persistir/responder, así dos procesos que abren el mismo `TECOLOTE_PUBLICATION_STORE`
  (p. ej. dos sesiones stdio) no se borran entradas `submitted` entre sí. No hay lock de sistema
  de archivos: la ventana entre leer y renombrar sigue existiendo (una colisión exacta puede perder
  una escritura); la solución completa (lock) queda en T6.3 si el benchmark/uso lo justifica, y el
  README advierte que un archivo es compartible pero sin lock duro.
- **Limpieza del temporal (review 371 F-2)**: si `writeFileSync` o `renameSync` fallan, el
  `.tmp-*` se borra en el `catch` antes de propagar el error; el archivo previo queda intacto.
- **Retención (review 371 F-3)**: el archivo conserva una entrada por clave de publicación y no
  se poda automáticamente; cada mutación reescribe el mapa completo (coste O(n) con n = claves
  vistas). T6.3 fija la política de retención (cota o limpieza manual documentada) con datos del
  benchmark. Mientras tanto el README indica cómo reiniciarlo (borrar el archivo con el servidor
  detenido).

### D2 — `submitting` recuperado de disco se trata como `unknown`

Una entrada `submitting` cargada al arrancar significa que el proceso anterior murió entre
`begin` y `complete`: el POST pudo o no haberse aplicado. Al cargar, se mapea a
`unknown` con `reason: "recovered in-flight publication after restart"` y se persiste; el
pipeline ya reconcilia `unknown` por marcador (encontrado ⇒ `submitted` sin POST; ausencia
confirmada ⇒ `ready` y un solo reintento; error de lectura ⇒ sigue `unknown`). Desde el fix de
F-1 (review 371), `get`/`put` releen el disco y pueden ver un `submitting` escrito por **otro**
proceso; la misma recuperación se aplica ahí: sólo un `submitting` propio (POST en vuelo en
este proceso, pista `localInFlight`) se conserva como `submitting` y no se reconcilia
(review 373 F-1); uno ajeno se convierte en `unknown` con motivo de recuperación, se persiste y
el pipeline lo reconcilia por marcador.

- *Alternativa considerada:* dejar `submitting` como estado propio y tratarlo como "en vuelo"
  tras el reinicio. **Rechazada:** no hay POST en vuelo tras un reinicio; devolver `unknown` sin
  reconciliar bloquearía la clave para siempre.
- *Alternativa considerada:* borrar la entrada `submitting` al cargar. **Rechazada:** si el POST
  anterior sí llegó a Gitea, borrar y republicar duplica la review; reconciliar el marcador es
  exactamente la herramienta para ese caso.
- Límite admitido: dos procesos con tiendas durables distintas (archivos distintos) no se
  coordinan entre sí; con el mismo archivo, la última escritura gana y el marcador sigue siendo
  el ancla de reconciliación. No se añade lock entre procesos (fuera de alcance; ver D6).

### D3 — Archivo corrupto o versión desconocida falla cerrado

Si el archivo existe pero no parsea, no tiene la forma esperada o `version !== 1`, la carga lanza
un `ValidationError` con la ruta y el motivo (mensaje accionable: apartar/corregir el archivo).
No se ignora en silencio ni se inicializa vacío: hacerlo permitiría republicar lo ya publicado.

- *Alternativa considerada:* renombrar el archivo a `.corrupt` y empezar vacío. **Rechazada:**
  recuperación automática que pierde `submitted` ⇒ duplicados silenciosos; fallar cerrado con
  mensaje claro deja la decisión a quien opera.
- *Alternativa considerada:* escribir `entries: {}` en el primer arranque. **Rechazado:**
  mantener "no existe ⇒ vacío" y no escribir nada hasta la primera mutación (cero efectos
  laterales al cargar).

### D4 — `get_cached_review`: read-only, por head, miss normal, sin pack

Tool 21, `get_cached_review({owner, repo, number, schema_version?, prompt_hash?, model_id?, force?})`.
La caché se indexa también por `(owner, repo, head_sha)` (`keysForHead`), así que la tool resuelve el
head con un solo `getPR` barato y busca por ese índice: **no reconstruye el pack de validación**
(review 376 F-1). Hit ⇒ `{status: "hit", schema_version, review, rendered, evidence, downgrades,
evidence_hash?}`; miss ⇒ `{status: "miss", reason}` (nunca `isError`). `prompt_hash`/`model_id` son
filtros opcionales: si se manda uno o ambos, sólo se consideran claves que coincidan (nunca se
ignora un filtro; review 376 F-2); si no se manda ninguno, se toma la última clave validada de ese
head. `force: true` ⇒ miss `force` sin leer Gitea ni la caché. El índice se reconstruye desde el
`Map` del store al crear la caché, así un store pre-poblado también resuelve (review 376 F-3).

- *Alternativa considerada:* resolver el `source_hash` construyendo el pack en cada consulta.
  **Rechazada:** contradice el Purpose (recuperar sin reconstruir el pack), ata el hit a que el
  clon/openspec/CI funcionen en ese instante y da a una consulta read-only el coste de
  `get_review_pack` (review 376 F-1).
- *Alternativa considerada:* tool que escriba o invalide la caché. **Rechazada:** la caché se
  llena sola al validar; una tool de escritura añade superficie sin caso de uso.
- *Alternativa considerada:* miss como error de tool. **Rechazada:** un miss es el estado normal
  de una clave nueva.

### D5 — `get_cached_review` sólo lee el PR y la caché en proceso

La tool hace un único `getPR` (para el head actual) y consulta la caché en memoria; no construye
pack, no publica, no comenta, no llama a un LLM. Si la lectura del PR falla, el error tipado normal
de `asToolError` (nunca se presenta como miss). La caché por defecto (`defaultReviewCache` en
`src/review/cache.ts`) es la misma que usa el pipeline de publicación, así que un hit refleja lo que
`publish_validated_review` validó en este proceso.

- *Alternativa considerada:* consultar la caché por `(owner, repo, head)` sin identidad de
  fuente y construir el pack para desambiguar. **Rechazada:** el índice por head ya identifica las
  claves de ese head; la identidad de fuente queda en la clave (y en el `review` devuelto) y el
  pack no aporta nada para un lookup read-only.

### D6 — Benchmark primero; semáforos/cola/mirror sólo si el benchmark lo justifica

`T6.3`: script de benchmark reproducible (`scripts/bench-review-runtime.mjs`) que mide con
`time`/`process.hrtime` y N corridas concurrentes: clones efectivos (contador en
`withWorktree`/`ReviewContext`), latencia de `get_review_pack`/`validate_review` en frío y en
caliente, memoria (`process.memoryUsage().rss`) y tamaño del archivo de tienda. Sólo se adopta:
semáforo global y por repo, cola acotada, o `bare-mirror` con locks/LRU **si** el número lo
muestra (el informe del benchmark se genera local fuera del repo, p. ej. `~/.cache/tecolote/bench/`; `reports/` está ignorado y no se versiona). Si no muestra degradación
medible con N concurrentes realistas, no se implementa control nuevo y el informe lo documenta.

- *Alternativa considerada:* implementar semáforos/cola/mirror de entrada "por si acaso".
  **Rechazada:** el plan lo prohíbe expresamente ("las hipótesis de rendimiento se miden, no se
  asumen") y añade estado/concurrencia donde hoy hay corrección.
- *Alternativa considerada:* `--depth 1` / partial clone para acelerar. **Rechazada:** altera
  `merge-base` y la fidelidad del diff; el propio plan lo excluye.


### D7 — Muestra = historial del portfolio; juez determinista (sin LLM) y retroalimentación

Dos insumos adicionales pedidos por Ricardo (26-dic): (a) el benchmark debe comparar la versión pasada contra
lo que hay hoy, y (b) la muestra es **todo el historial de PRs del portfolio** (`example/portfolio`), no
sólo el golden set; tecolote debe usar esos resultados para proponer mejoras futuras.

- **Corpus congelado (local, no versionado)**: `evals/extract_portfolio_corpus.py` baja de Gitea todos los
  PRs (abiertos, mergeados, cerrados), sus reviews (tecolote y humanos, con bodies), los commits de cada PR
  y los metadatos de las propuestas locales del watch (verdict/event/model_id/prompt_hash/protocol) y
  escribe localmente FUERA del árbol versionado (por defecto `~/.cache/tecolote/portfolio/corpus.json`;
  el script se niega a escribir dentro de un checkout git — review 380 F-1). **Privacidad
  (review 107 F-1, review 380 F-1)**: el repo de la muestra es privado y este repo es público; el corpus
  crudo no se versiona y sólo se publican agregados sanitizados (`feedback.json` y el reporte: conteos,
  severidades, áreas de primer nivel, sin rutas, títulos ni bodies). El blob que quedó en la historia al
  mergear #107 (`c185a2b`) se purgó: historia reescrita con `git filter-branch --index-filter 'git rm
  --cached --ignore-unmatch evals/portfolio/corpus.json'` y force-push de `archivo-redactor` (`a8475b8`),
  `task/108-f6-cache` (`0a8de1c`) y `task/109-portfolio-followup` (`c6cd167`), borrado de
  `refs/pull/107/head` y `git gc --prune=now` en el repo bare de Gitea; verificado `/raw/...?ref=c185a2b`
  → 404, `git cat-file` del blob inexistente y espejo GitHub vacío. Los informes de `reports/`
  (spike de CodeGraph y feedback del portfolio) salieron del árbol en #111 pero siguen alcanzables en el
  historial (p. ej. `a8475b8`); su contenido es agregado/sanitizado (sin rutas, títulos ni bodies) y se
  acepta su permanencia sin reescribir historia (review 387 F-2). `--api-base` se toma de
  `GITEA_API_BASE` (sin URL horneada, review 107 F-6) y las listas de reviews/commits se paganinan
  (`limit=50`, review 107 F-3).
- **Juez determinista** (`evals/analyze_portfolio_feedback.py`): adapta AACR-Bench (Precision/Recall/F1,
  tiempo, tokens) sin juez LLM — localización exacta por path/severidad, atención entre rondas consecutivas
  del mismo PR (hallazgo que desaparece = atendido; que sigue = persistente), veredictos normalizados
  (formatos en prosa previos al sello incluidos), desenlaces (request_changes→merge, merge con hallazgos
  abiertos, latencia review→merge). El `expected_findings` de `evals/golden-prs.yaml` sigue siendo la
  anotación de verdad para los 13 casos curados.
- **Versión pasada vs hoy**: el mismo corpus se parte por era del revisor (`pre-sello` con veredicto en
  prosa vs `v3-con-sello` con sello, gate y findings estructurados) y el informe muestra la tendencia;
  el harness de runtime (T6.3, tarea 3.3) añadirá la comparación de binarios `v0.2.0` / `0.3.0` / `archivo-redactor`
  sobre el mismo corpus (ms, clones, RSS, hash de pack byte a byte).
- **Retroalimentación** (`evals/portfolio/feedback.json` + informe Markdown local fuera del repo, por defecto `~/.cache/tecolote/portfolio/feedback-report.md`):
  cada lección (`L1..L6`) lleva evidencia numérica y destino (`prompt+pack`, `prompt+gate`, `pack+policy`,
  `gate+process`, `benchmark`). Las lecciones son la entrada para editar `evals/review_prompt.md` y las reglas
  del pack en iteraciones siguientes; el propio informe sirve de línea base para medir si la lección movió
  la aguja en la siguiente corrida del corpus.

- *Alternativa considerada:* correr el juez LLM de AACR-Bench (Sonnet) y generar reviews nuevos con modelos
  live. **Rechazada:** Ricardo lo vetó ("sin hacerlo con modelos live"); encarece, no es reproducible y
  mete al LLM que queremos medir dentro del juez.
- *Alternativa considerada:* pedir el dataset AACR-Bench a HF y traducir su formato. **Rechazada:** mide
  otro producto sobre otros PRs; la muestra pedida es el historial propio del portfolio.
- *Alternativa considerada:* etiquetar a mano cada hallazgo como falso positivo/TP. **Rechazada:** no hay
  esa etiqueta en el historial; la atención entre rondas es la señal observable sin inventar verdad.

**Riesgos y reversibilidad:** la tienda durable es opt-in (env); `get_cached_review` es aditiva;
el benchmark es un script sin efecto en runtime. Cualquier control de escala de T6.3 entra sólo
tras su medición y es reversible por flag.
