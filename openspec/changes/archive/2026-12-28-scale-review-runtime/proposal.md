## Why

La fase **F5 `unify-review-runtime`** cerró ARQ-15, ARQ-11, ARQ-8 y la parte de ARQ-13 del runtime,
pero la revisión de arquitectura local del autor (fuera del repo) deja abiertos los puntos de
**escala** del plan de integración (fuera del repo; F6 `scale-review-runtime`):

- **T6.1 — tienda de publicaciones en proceso**: `createPublicationStore()` es un `Map` por
  proceso (`src/review/publication-store.ts`). Tras un reinicio (stdio se relanza en cada sesión),
  la clave publicada se pierde: la misma Review se vuelve a publicar (POST duplicado) o un estado
  `submitting`/`unknown` del proceso anterior desaparece sin reconciliar contra Gitea.
- **T6.2 — caché de reviews sin consulta**: `createReviewCache()` sólo la consume el pipeline
  (`publish_validated_review`); no hay forma read-only de saber si una review validada está en
  caché ni de recuperarla sin volver a construir el pack.
- **T6.3 — escala**: no hay benchmark ni control de concurrencia (semáforos, cola acotada,
  mirror por repo); cualquier cambio ahí debe medirse antes de adoptarse (el plan descarta asumir
  hipótesis de rendimiento).

## What Changes

- **`PublicationStore` durable** (`src/review/publication-store.ts`, `src/types/review.types.ts`):
  `createDurablePublicationStore({ filePath })` con archivo JSON atómico (temporal + `rename`),
  estado serializado en cada mutación (`ready`/`submitting`/`submitted`/`unknown`), carga al
  arrancar; una entrada `submitting` recuperada de disco se trata como `unknown` (pudo o no
  haberse publicado) y el pipeline la reconcilia por marcador antes de cualquier POST. Archivo
  corrupto o de versión desconocida ⇒ error tipado (fail-closed, nunca se publica a ciegas).
  El composition root (`src/index.ts`) lo activa con `TECOLOTE_PUBLICATION_STORE=<ruta>`; sin la
  variable sigue la tienda en memoria (sin escrituras a disco por defecto).
- **`get_cached_review`** (21ª tool, read-only, opcional): consulta la caché de reviews validadas
  por `(owner, repo, head, source/pack hash, prompt_hash, model_id)`; hit devuelve la review
  validada (y su render y `schema_version`), miss es un resultado normal (`status: "miss"`,
  `reason`), nunca un error. No publica ni llama a Gitea ni a un LLM.
- **Benchmark antes de escala** (`scripts/bench-review-runtime.mjs` o equivalente): mide clones
  por corrida, latencia de pack/validate y memoria con N corridas concurrentes sobre repos de
  tamaño representativo; sólo se adopta (semáforos global/por repo, cola acotada, mirror con
  locks, LRU) lo que el benchmark demuestre. `partial clone`/`--depth` queda fuera.
- **Spec deltas**: `review-publication` (`Publication idempotency and states` con persistencia
  durable y recuperación de `submitting`); nueva capability `review-cache` con la tool
  `get_cached_review`.

## Impact

- Capabilities afectadas: `review-publication` (modificada), `review-cache` (nueva).
- Tools: 20 → 21 (`get_cached_review`), read-only; sin cambios de esquema en las existentes.
- Cambio observable: con `TECOLOTE_PUBLICATION_STORE` configurado, reiniciar la sesión ya no
  duplica una publicación de la misma clave y un `unknown` sobrevive al reinicio; sin la variable,
  comportamiento actual.
- Reversible: sí — la tienda durable es opt-in por env; `get_cached_review` es aditiva.

## Non-Goals

- No se cambia el formato del pack, sus hashes, la gate (`computeVerdict`) ni el renderer.
- No se hace el retry de POST ni se relaja la regla de `unknown` (sigue sin reintento ciego).
- No se persiste la caché de reviews validada (sigue en proceso; la tool consulta la del proceso).
- No se toca `main` ni el espejo GitHub; no se añaden dependencias.
