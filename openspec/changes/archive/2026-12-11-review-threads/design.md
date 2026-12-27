## Context

El PR recibe dos clases de comentarios que no son intercambiables: los de la **línea de tiempo** (`POST /issues/{n}/comments`, tool `comment_pr`) y los **anclados a una línea del diff** (`POST /pulls/{n}/reviews` con `comments[]`, tools `submit_review`/`inline_comment`). Sólo los segundos tienen hilo y estado de resolución (`resolver`), y hasta ahora el servidor no podía ni listarlos ni responderlos.

Verificado contra la instancia real (Gitea **1.27.0**, `gitea.example.com`):

| Petición | Resultado |
|---|---|
| `POST /pulls/{index}/comments/{id}/replies` | **existe** (`repoCreatePullReviewCommentReply`), 201 + `PullReviewComment` |
| `POST /pulls/{index}/reviews/{id}/comments` | **405** (esa ruta sólo acepta `GET`) |
| `POST /pulls/{index}/reviews/{id}/replies` | **405** |
| `GET /pulls/{index}/comments` | **404** `not found` |
| `GET /pulls/{index}/reviews` | 200, cada review con `comments_count` pero **sin** array `comments` |

El 405 que se documentó como «la API no acepta respuestas inline» viene de las dos rutas de `reviews`: el endpoint de respuesta vive bajo `pulls/{index}/comments/{id}`, no bajo `reviews`.

## Goals / Non-Goals

**Goals:**
- Responder un hilo de review existente y que la respuesta quede anclada a la misma línea
- Listar los hilos de un PR con su `id` (lo que `reply_comment` y `resolve_comment` necesitan) y su estado (`resolver`)
- Filtrar el listado por review
- Errores traducidos con el patrón del repo (`ok`/`asToolError`)

**Non-Goals:**
- No editar ni borrar comentarios (Gitea expone borrar comentarios de review, pero editar no; y borrar es otra decisión)
- No sustituir `comment_pr`: la línea de tiempo sigue siendo otra cosa
- No paginar el listado (Gitea no pagina `reviews` ni sus comentarios)
- No notificar ni reabrir hilos: eso ya lo hace `resolve_comment`/`unresolve_comment`

## Decisions

### Decisión 1: `POST /pulls/{index}/comments/{id}/replies` y no las variantes de `reviews`

**Opción elegida:** el endpoint de replies bajo `pulls/{index}/comments/{id}`.

**Alternativas consideradas y descartadas:**
- `POST /pulls/{index}/reviews/{id}/comments` — es la que producía el 405: en esta versión esa ruta sólo admite `GET`. Es el origen del diagnóstico equivocado que se documentó antes.
- `POST /pulls/{index}/comments` con `in_reply_to` (estilo GitHub) — no existe en Gitea: 405.
- `comment_pr` citando el hilo — funciona pero deja el comentario en la línea de tiempo, sin ancla ni hilo, y el hilo original sigue abierto: el revisor no ve la respuesta donde la escribió.
- `submit_review` con un `comments[]` nuevo — **crea** un comentario nuevo en vez de responder; duplica el hallazgo.

**Razón:** es la única ruta que produce una respuesta dentro del mismo hilo, y es 1:1 con lo que el usuario ve en la UI.

### Decisión 2: El `id` del comentario es global, pero la ruta exige `number`

**Opción elegida:** `reply_comment` pide `owner`, `repo`, `number` y `comment_id`, igual que `resolve_comment` pide `comment_id` sin `number`.

**Alternativa considerada:** derivar el PR desde el comentario con `GET /pulls/comments/{id}`.

**Razón:** la ruta de replies exige el `index` del PR en el path y Gitea no expone un endpoint que traduzca `comment_id` → `index` (sólo `GET /pulls/comments/{id}/resolve` no lo necesita). Derivarlo costaría una petición extra y una tabla de correlación que el servidor no tiene por qué mantener; el consumidor normalmente ya está mirando el PR.

### Decisión 3: `list_review_comments` recorre `reviews` → `reviews/{id}/comments`

**Opción elegida:** `GET /pulls/{index}/reviews`, y por cada review con `comments_count > 0`, `GET /pulls/{index}/reviews/{id}/comments`.

**Alternativas consideradas y descartadas:**
- `GET /pulls/{index}/comments` — **404** en esta versión; es el listado que uno esperaría y no existe.
- Usar el `comments` que trae cada review en el listado — el objeto `PullReview` sólo trae `comments_count`, no los comentarios.

**Razón:** son 1 + N peticiones con N = reviews con comentarios (habitualmente 1–2), y evita inventar un listado que la API no da. Si `review_id` viene, es una sola petición.

### Decisión 4: El listado devuelve `resolved` calculado, no el objeto crudo de Gitea

**Opción elegida:** cada comentario sale como `{ id, path, line, author, resolved, created_at, body, url }`, con `resolved = resolver !== null`.

**Alternativa considerada:** devolver el JSON de Gitea tal cual.

**Razón:** el consumidor (un agente) decide entre `reply_comment` y `resolve_comment` con ese campo; `resolver: {login, ...}` con 30 campos del usuario es ruido. Se conserva `author` porque «quién lo dijo» sí cambia la respuesta.

### Decisión 5: Las dos tools en un solo archivo de tipos

**Opción elegida:** `src/types/tools/review-threads.types.ts` con las dos.

**Razón:** comparten `prIdentifierSchema` y el campo `comment_id` (reusado de `comment-thread.types.ts`, sin redefinirlo). Es la convención del repo: un archivo de tipos por tema, no por tool.

### Decisión 6: el listado es plano y lleva `review_id`; las respuestas son entradas propias

**Opción elegida:** una entrada por comentario (la respuesta incluida), cada una con `review_id`, `path` y `line`; sin campo de padre.

**Alternativa considerada:** agrupar respuestas bajo su comentario raíz con un array `replies`.

**Razón:** Gitea **no expone** el id del padre: el objeto `PullReviewComment` de 1.27 no tiene `in_reply_to` ni equivalente (verificado: dos comentarios del mismo hilo devuelven exactamente las mismas claves). Agrupar obligaría a inventar la relación por `(path, position)` o por «el más viejo es el padre», y dos hilos distintos sobre la misma línea se fusionarían mal. Se publica el hecho (`review_id` + `line`) y el consumidor agrupa si lo necesita.

**Consecuencia documentada:** `resolver` vive sólo en el primer comentario del hilo; la respuesta devuelve `resolved: false` aunque su hilo esté cerrado. Para cerrar hay que resolver el **primero** del grupo.

## API

```typescript
// list_review_comments
list_review_comments({ owner, repo, number, review_id? })
// → [{ id, path, line, author, resolved, created_at, body, url }]

// reply_comment
reply_comment({ owner, repo, number, comment_id, body })
// → { id, path, line, created_at, url }
```

## Client API

```typescript
class Client {
  async listReviewComments(
    owner: string, repo: string, number: number, reviewId?: number,
  ): Promise<PullReviewCommentResponse[]>

  async replyReviewComment(
    owner: string, repo: string, number: number, commentId: number, body: string,
  ): Promise<PullReviewCommentResponse>
}
```

## Risks / Trade-offs

- **[Riesgo] Responder dos veces el mismo hilo** si el agente reintenta: Gitea no deduplica. → Mitigación: el resultado devuelve el `id` del comentario creado y la descripción dice que no se reintente a ciegas.
- **[Trade-off] `list_review_comments` hace 1 + N peticiones.** Aceptado: N es el número de reviews con comentarios; el listado no se usa en bucles cerrados.
- **[Trade-off] Sin paginación.** Un PR con cientos de hilos devolverá todo el JSON. Aceptado: los PRs de este flujo son chicos, y Gitea no pagina estos endpoints.
- **[Riesgo] `line` puede venir `null`** en comentarios sobre la línea vieja, marcados como *outdated*, o cuando Gitea no pudo anclar el comentario (`position: 0`). → El tipo lo declara nullable, el `0` se mapea a `null` y el test lo cubre; no se inventa un número.

- **[Hallazgo, fuera del alcance] `submit_review` manda `new_line_num`/`old_line_num`**, pero en Gitea 1.27 el schema de `CreatePullReviewComment` se llama `new_position`/`old_position`: el campo desconocido se ignora y el comentario queda con `position: 0` (medido en el PR #26: el hilo se dibuja al inicio del diff, no en la línea pedida). Arreglarlo es otro change — toca `submit_review`, que no está en el alcance de éste.

## Archivos afectados

| Archivo | Cambio |
|---------|--------|
| `src/client.ts` | **+** `listReviewComments()`, `replyReviewComment()` |
| `src/types/client.types.ts` | **+** `PullReviewCommentResponse`, `PullReviewSummary` |
| `src/types/tools/review-threads.types.ts` | **NEW** |
| `src/tools/list-review-comments.ts` | **NEW** |
| `src/tools/reply-comment.ts` | **NEW** |
| `src/index.ts` | **+** registro en `toolRegistrations` e `inputSchemasByName` |
| `src/__tests__/tools/list-review-comments.test.ts` | **NEW** |
| `src/__tests__/tools/reply-comment.test.ts` | **NEW** |
| `src/__tests__/client.test.ts` | **+** tests de las dos llamadas HTTP |
| `src/__tests__/index.test.ts` | **+** los dos nombres en `EXPECTED_TOOL_NAMES` (15) |
| `README.md` | **+** filas en la tabla y nota de hilos |
| `scripts/test-tool.sh` | **+** casos manuales |
