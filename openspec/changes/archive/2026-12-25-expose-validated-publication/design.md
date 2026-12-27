## Context

Fase F3 del plan de integración (`reviews/2026-12-20-arquitectura/PLAN-INTEGRACION.md`, sección
«F3 — expose-validated-publication»). Cierra **ARQ-1** y da consumidor productivo a la caché de
reviews (ARQ-13 parcial). Punto de partida (`archivo-redactor`, `91b589d`):

- `publishReview` (`src/review/publish.ts`) valida (`validateReview` con opciones v1), renderiza
  y publica con el evento de la gate, pero **ninguna tool lo llama**; sólo lo usan tests.
- `submit_review` es la única tool que publica; su enum acepta `approve` y lo mapea directo a
  `APPROVED` sin validar ni pasar por la gate.
- `validateReview` v2 es fail-closed: exige `options.v2` (`mergeBase`, `diagnostics`,
  `expectedSourceHash`, `expectedEvidenceHash`); `validate_review` y `publishReview` no lo pasan.
- `renderReview` acepta `changedFiles` (regla 5) y `evidenceValidations` (lado del ancla), pero
  `publishReview` no los pasa: al publicar v2 la regla 5 y el lado derivado no se aplicarían.
- `createReviewCache` (`src/review/cache.ts`) existe con clave
  `(owner, repo, head_sha, pack_hash, prompt_hash, model_id)` y **no tiene consumidor**; además
  rechaza entradas que no sean `schema_version` v1.
- Entre los SDK/CLI hay 19 tools (`get_review_evidence` es la 19).

## Goals

- Un único camino de publicación validada desde MCP: `publish_validated_review` (pack v1 o v2
  según el `schema_version` del Review → validate con esa identidad/contexto → gate → render con
  contexto → publish), con el evento siempre de la gate.
- El input de esa tool no puede pedir `event`, `commit_id`, `worktree_path` ni `publisher`:
  nadie publica como aprobado ni salta la identidad por un campo de entrada.
- Idempotencia con estados explícitos y reconciliación: mismo head+fuente+evidencia+Review ⇒ una
  sola review publicada; un fallo ambiguo del POST no se reintenta a ciegas.
- La caché de reviews tiene consumidor en el pipeline: mismo `source_hash` (aunque cambie el CI,
  o sea `evidence_hash`) reutiliza la review validada sin volver al LLM.
- v1 sigue validando, renderizando y publicando byte a byte igual.

## Non-Goals

- No se quita `approve` de `submit_review` ni se tocan `approve_pr`/`reject_pr` (decisión de
  producto archivada, `submit-review/spec.md`).
- No se toca la gate pura (`computeVerdict`) ni las reglas de evidencia v2 (F2), ni la salud del
  pack (F4).
- No hay tienda durable de publicaciones ni `get_cached_review` (F5/F6); la tienda es en proceso.
- No se añade retry con backoff para el POST (F5 toca el retry por método en `client.ts`).
- No se toca `main` ni el espejo GitHub.

## Decisions

### D1 — `publish_validated_review` es el camino validado; `submit_review` queda como primitiva

Se añade la tool `publish_validated_review` que ejecuta el pipeline completo y publica el evento
calculado por la gate. `submit_review` se conserva intacta (enum con `approve`, POST directo) y
su descripción la etiqueta como primitiva de bajo nivel que no valida ni corre la gate.

- *Alternativa considerada:* poner la gate dentro de `submit_review`. **Rechazada:** rompe una API
  pública con wrappers (`approve_pr`/`reject_pr`) y una decisión de producto archivada; además
  `submit_review` no tiene el input para reconstruir el pack (le faltan `publisher`/`run_checks`
  y la identidad).
- *Alternativa considerada:* retirar `approve` de `submit_review`. **Rechazada:** mismo motivo;
  el plan (I-8) y el spec lo fijan.

### D2 — El input no lleva `event`/`commit_id`/`worktree_path`/`publisher`; el evento sale de la gate

`publish_validated_review({owner, repo, number, review, run_checks?, force?})` con
`schema.strict()` (campos extra rechazados). El evento publicado es `validation.verdict.event`
(`comment` o `request_changes`; `approve` no existe en la gate). El `commit_id` enviado a Gitea es
el `head_sha` validado y el head se re-resuelve antes del POST: si se movió ⇒ `stale_head`, cero
POST.

La identidad del publicador **no** es un campo de entrada: la gate decide `request_changes` vs
`comment` comparando el `author` del PR con el login de la cuenta que firma (la del token).
En `validate_review` (sólo lectura) `publisher` sigue siendo opcional para simulación; en
`publish_validated_review` el pipeline lo deriva de `GET /user` (método nuevo
`client.getAuthenticatedUser()` en `src/client.ts`, tarea 1.1) y la tool no lo acepta: un
`publisher` en el input es campo extra y se rechaza.

- *Alternativa considerada:* aceptar `event` y compararlo con la gate. **Rechazada:** dos fuentes
  de verdad para el mismo hecho; el error de comparación llega tarde y el campo invita al abuso.
- *Alternativa considerada:* aceptar `worktree_path` (validación local). **Rechazada:** F1 marcó
  esa ruta `local_only`/`publishable: false`; publicar exige el head real.
- *Alternativa considerada:* aceptar `publisher` y rechazarlo si no coincide con el login del
  token. **Rechazada:** campo que no puede usarse sin error; si se acepta igual hay que
  confiar en la comparación; eliminarlo del input es más simple y mata la vía de degradar
  `request_changes` a `comment` (review 299 F-1).

### D3 — El pipeline elige la versión del pack según el Review y valida con su contexto

`ReviewPipeline.run` reconstruye el pack en la versión del Review: `schema_version: "1"` ⇒ pack
v1 y `validateReview` v1 con `expectedPackHash` = `pack_hash` del pack reconstruido (la identidad
v1 se comprueba, no se omite); `schema_version: "2"` ⇒ pack v2 y `validateReview` v2 con
`options.v2` (`mergeBase`, `diagnostics`, `expectedSourceHash`, `expectedEvidenceHash`) y
`renderReview` con `changedFiles` + `evidenceValidations`. `publishReview` acepta el contexto y lo
propaga. La tool `validate_review` deja de rechazar `Review` v2: reconstruye el pack v2 y valida
contra él.

- *Alternativa considerada:* publicar v2 con el contexto v1 (dejar el rechazo fail-closed) y
  publicar sólo v1 en F3. **Rechazada:** el plan pide que F3 ate la publicación a `source_hash`;
  sin cablear v2 el pipeline no puede cerrar ARQ-1 sin reabrir F2.
- *Alternativa considerada:* construir siempre el pack v2 y validar v1 contra él. **Rechazada:**
  un pack v2 no tiene `pack_hash`; sin `expectedPackHash` el validador v1 omitiría el chequeo de
  identidad en silencio (review 299 F-2). Un Review v1 se valida contra pack v1.
- *Consecuencia:* la regla (5) y el lado `old` del inline (F2, tarea 1.5/1.6) por fin se aplican
  en la publicación, no sólo en tests.

### D4 — Idempotencia: clave derivada + marcador HTML añadido por el publicador

Clave = SHA-256 del JSON canónico de `{v: 1, owner, repo, head_sha, source_hash, evidence_hash,
review_hash, gate_version, render_hash}` (`review_hash` = SHA-256 del Review canónico recibido;
`render_hash` = SHA-256 del body renderizado antes del marcador). El body publicado es
`render.body` seguido de `\n\n<!-- tecolote-review:<key> -->\n` (constante exportada
`REVIEW_MARKER_PREFIX`). El renderer **no** cambia: el marcador lo añade el publicador, así v1
sigue siendo byte-idéntico y el `render_hash` es verificable.

- *Alternativa considerada:* marcador dentro de `renderReview`. **Rechazada:** rompería el golden
  v1 byte-idéntico y metería estado de publicación en una función pura.
- *Alternativa considerada:* idempotencia sólo por hash de la review, sin marcador en Gitea.
  **Rechazada:** sin marcador no hay forma de reconciliar contra las reviews ya publicadas tras un
  fallo ambiguo.
- *Alternativa considerada:* tienda durable (SQLite/archivo). **Rechazada:** el plan la fija en
  F6; en F3 basta un `Map` en proceso inyectable.

### D5 — Estados y reconciliación; `unknown` nunca se reintenta

`PublicationStore` (factory, `Map` interno): `get(key)`, `begin(key)` (registra `submitting`),
`complete(key, {review_id, state})`, `markUnknown(key, reason)`. Antes de publicar: si hay
`submitted` ⇒ `already_published` sin POST; si hay `unknown`/`submitting` ⇒ reconciliar con
`GET /pulls/{n}/reviews` (paginado, acotado) buscando el marcador en el body: encontrado ⇒
`complete` y `submitted` (sin POST); ausencia confirmada ⇒ `ready` y se reintenta el flujo una
vez; si la lectura falla ⇒ `unknown` otra vez, cero POST. Un 5xx o timeout en el POST ⇒
`markUnknown`, se devuelve `status: unknown` y **no** se reintenta.

- *Alternativa considerada:* retry automático del POST ante 5xx/timeout. **Rechazada:** mismo
  motivo que ARQ-8; un POST de review no es idempotente del lado del servidor y podría duplicar
  reviews.
- *Límite admitido:* la carrera entre el recheck y el POST (dos llamadas concurrentes con la
  misma clave) no se elimina sin soporte del servidor; el segundo POST sólo puede ocurrir en esa
  ventana y se documenta en el spec.

### D6 — `force` salta la idempotencia y la caché

`force: true` ignora la entrada `submitted` de la tienda y la caché de reviews (se revalida, se
re-renderiza y se publica otra review; no se reconcilia). Queda documentado en el spec y en la
descripción de la tool.

### D7 — La caché de reviews versiona `source_hash` en v2

`createReviewCache` acepta entradas v1 y v2; la clave v2 usa `source_hash` en lugar de
`pack_hash` (un cambio de `evidence_hash`, p. ej. CI `pending`→`success`, **no** invalida la
entrada) y conserva `prompt_hash`/`model_id`. El pipeline consulta la caché antes de validar:
un hit reutiliza la review validada almacenada y se re-renderiza con el contexto actual; un
`force` la ignora.

- *Alternativa considerada:* incluir `evidence_hash` en la clave. **Rechazada:** cualquier
  transición de CI invalidaría la review validada y obligaría a volver al LLM; los hechos de
  fuente (que es lo que la review cita) no cambiaron.
- *Riesgo cierto y aceptado (review 299 F-3):* el renderer **no** pinta el estado de CI; la
  sección «Verificación» del cuerpo es `review.verification` (prosa del LLM) o un default de
  conteos de evidencia. Una review generada con CI `pending` y reutilizada tras `pending→success`
  puede publicar prosa que mencione el CI viejo, con el `evidence_hash` nuevo. Se acepta porque
  el cuerpo cita la fuente (`source_hash`), no la observación: el pipeline informa el desvío en
  `reasons` (`evidence_changed`) cuando el `evidence_hash` de la entrada difiere del actual, y la
  descripción de la tool advierte que el texto de Verificación queda congelado con la identidad
  de fuente (`source_hash`/`pack_hash`). Quien necesite prosa fresca de CI usa `force`.
- *Consecuencia:* la entrada de caché guarda `evidence_hash` para poder reportar ese desvío.

### D8 — Salida tipada y estados de la tool

`PublishValidatedReviewPayload = { status: 'submitted' | 'already_published' | 'unknown' |
'stale_head', review_id?: number, state?: string, event?: 'comment' | 'request_changes',
verdict?: string, idempotency_key?: string, source_hash?: string, evidence_hash?: string,
reasons: string[] }`. Una review inválida es error de tool (`ValidationError` con los errores de
validación y los `downcodes`), sin POST. `stale_head` no es error de tool: es un estado con
`reasons` nombrando ambos shas.

- *Alternativa considerada:* devolver `isError` para `stale_head`. **Rechazada:** no es un error
  del caller ni del servidor; el flujo normal es rehacer el pack y reintentar.

### D9 — E2E local sin red: git real + stub HTTP de Gitea

La prueba E2E (T3.5) usa un repo git local real (bare origin + worktree de prueba) y un servidor
HTTP `node:http` que responde lo mínimo de la API de Gitea (PR, reviews, commit status). Así se
ejerce `Client` real (incluidos POST y GET), el body se compara byte a byte y no se necesita red.

- *Alternativa considerada:* PR real en un repo scratch de Gitea. **Rechazada:** CI es offline y
  sin token; el plan prohíbe tocar Gitea real desde tests.
