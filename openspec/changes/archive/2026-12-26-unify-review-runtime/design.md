## Context

Hoy `get_review_pack` y `tecolote-review-pack` repiten la orquestación (resolver PR/head, crear
worktree, correr OpenSpec/CI/policy/checkers) con sus propias lecturas de `process.env`; `Client`
reintenta cualquier `5xx` hasta 3 veces incluso en `POST`/`PATCH`; `policy.ts` y `eslint.ts` tienen
cada uno su parser de YAML-lite; y `pack.ts` / `validate-review.ts` clonan el repo por separado.
La red es la suite (743 tests) y los goldens de packs.

## Goals

- Un solo `ReviewPackService` detrás de tool y CLI, con paridad byte a byte y sin `process.env` en
  la ruta de las tools.
- Retry seguro por método: `5xx` sólo en lecturas; `429` siempre.
- Un lexer YAML-lite único para policy y eslint.
- Un clon por `(owner, repo, head_sha)` y por corrida (pack + validate), con cleanup garantizado.

## Non-Goals

- Formato/hashes del pack, reglas de validación/salud, gate, renderer y publicación (F4/F3).
- Persistencia durable de tienda/caché o nuevas tools (F6).

## Decisions

### D1 — `ReviewPackService` único tool/CLI (ARQ-15)

`src/review/pack-service.ts` expone `buildPack(query: BuildPackQuery, deps: BuildPackDeps): Promise<PackBuildResult>`: `query` lleva `owner`, `repo`, `number`, `headSha?`, `packVersion?`, `runChecks?` y el entorno ya resuelto (`token`, `source?`, `baseUrl?`), y `deps` el port `client` y el `builder` inyectable. Los errores tipados (`NotFoundError`, `ValidationError`, …) suben tal cual (sin envoltura `Result`, coherente con `src/errors.ts`). La tool `get_review_pack` y el CLI `tecolote-review-pack` sólo adaptan entrada/salida
(MCP vs stdout) y mapean errores; la resolución de env vive en el composition root (`index.ts`,
`main` del CLI). Mismo head y versión ⇒ mismo JSON canónico y mismo hash por ambos caminos.

- *Alternativa descartada:* exportar una función común que siga leyendo `process.env` dentro.
  Rechazada: deja las tools imposibles de testear sin tocar el entorno y rompe la paridad si el
  CLI pasa overrides.

### D2 — Ports obligatorios en la ruta de review (ARQ-15)

Las tools de la ruta de review (`get_review_pack`, `validate_review`, `publish_validated_review`,
`get_review_evidence`) se tipan contra `ReviewPackClient` / `GiteaReviewPort` (interfaces que
`Client` satisface) y reciben instancias del composition root; `getBaseUrl()` sale del port, no de
`process.env.GITEA_BASE_URL`. Las 12 tools CRUD siguen con `Client` concreto (no hay razón para
abstraerlas). El `TECOLOTE_SEAL_BASE_URL` que hoy lee `publish.ts` se pasa como opción desde el
composition root, para que la ruta de publish tampoco dependa de `process.env` en medio de la lógica.

- *Alternativa descartada:* un contenedor de DI genérico. Rechazada: YAGNI; pasar los ports como
  argumentos explícitos en los handlers basta y es testeable con un cliente falso.

### D3 — Retry por método (ARQ-8)

`retryable = status === 429 || (method === 'GET' && status >= 500)`; cuando
Gitea manda `Retry-After` se respeta en lugar del backoff fijo. Un `POST`/`PATCH` que devuelve `5xx`
se propaga tal cual (una sola petición); la publicación validada ya tiene el estado `unknown` de F3
para reconciliar contra Gitea en la siguiente llamada y jamás reintenta el POST automáticamente.

- *Alternativa descartada:* reintentar `POST` sólo si la conexión falló antes de enviar. Rechazada
  en F3: el cliente no distingue con fiabilidad «no enviado» de «aplicado y respuesta perdida».

### D4 — `yaml-lite.ts` único (ARQ-11)

Un módulo `src/review/yaml-lite.ts` expone el lexer/parser del subconjunto que ambos callers
necesitan (claves, escalares con comillas/escapes, listas, comentarios, errores posicionales).
`policy.ts` y `eslint.ts` lo importan; no se agrega dependencia YAML. Los goldens de ambos se
comparten: los casos hoy divergentes (`policy.ts:39-88` vs `eslint.ts:243-282`) producen la misma
salida.

- *Alternativa descartada:* tomar una librería `yaml`. Rechazada: agrega dependencia y cambia
  aceptación de entradas que hoy la policy v1 considera inválidas (rompería `source_hash`).

### D5 — `ReviewContext` con singleflight y reuso de worktree (ARQ-13 parcial)

`ReviewContext.acquire({owner, repo, head_sha, token})` devuelve una promesa compartida por
`(owner, repo, head_sha)` dentro del proceso: el primer llamador clona y resuelve el worktree, los
concurrentes esperan la misma promesa; cada llamador recibe un lease y `dispose()` es idempotente;
el último `dispose()` limpia el worktree y la entrada (siempre en `finally`). El pipeline y
`validate_review` lo usan: pack + validate de una corrida es un solo clon. El fallback
`refs/pull/<n>/head` cuando no hay `head_sha` se mantiene, y el worktree sigue sin token en
`.git/config` (requisito de `review-pack` intacto). La caché de validación (F3) no cambia.

- *Alternativa descartada:* un worktree por `(owner, repo, pr)` sin lease. Rechazada: un PR puede
  moverse a otro head a mitad de la corrida y mezclaría shas.

### D6 — Verificación y no-regresión

La suite existente es la red: paridad de packs (goldens v1/v2), tests nuevos de retry por método,
goldens compartidos del lexer y contadores de clones en el runner espía. Los packs producidos deben
ser byte-idénticos a los de antes (mismos `pack_hash`/`source_hash`/`evidence_hash`).
