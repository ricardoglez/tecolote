## Context

Actualmente el MCP server tiene `inline_comment` e `inline_suggestion` que intentan hacer POST a `/pulls/{id}/comments`, un endpoint que **no existe en Gitea**. En Gitea, los inline comments SOLO se crean como parte de un Pull Request Review mediante `POST /pulls/{id}/reviews`.

Además, `approve_pr` y `reject_pr` ya usan el endpoint de reviews pero sin soporte para inline comments. Esto fuerza a quien revisa un PR a hacer múltiples llamadas (approve + inline comment aparte), cuando Gitea soporta todo en 1 solo review.

## Goals / Non-Goals

**Goals:**
- Crear `submit_review` que mapee 1:1 a `POST /pulls/{index}/reviews` de Gitea
- Soportar event (approve/request_changes/comment), body summary, y comments[] inline
- Refactorizar `approve_pr`/`reject_pr` para que internamente llamen `submit_review`
- Deprecar `inline_comment` e `inline_suggestion`

**Non-Goals:**
- No cambiar el schema ni la firma externa de `approve_pr`/`reject_pr` (son backward compatibles)
- No agregar flujo de pending review en 2 pasos (se puede agregar después si hace falta)
- No modificar `comment_pr` (timeline comment, endpoint diferente)

## Decisions

### Decisión 1: Una sola tool `submit_review` vs múltiples tools separadas

**Opción elegida:** Una sola tool `submit_review` que acepta event + body + comments[] opcional.

**Alternativa considerada:** Mantener `inline_comment` parcheándolo para usar reviews cada vez.

**Razón:** La API de Gitea no tiene un endpoint para inline comments sueltos — el concepto no existe. Forzar `inline_comment` a crear un review por cada comentario generaría N reviews en vez de 1 review con N comentarios, que es como funciona el code review real.

### Decisión 2: `approve_pr` y `reject_pr` como wrappers vs mergearlos en `submit_review`

**Opción elegida:** Mantenerlos como wrappers que internamente llaman `submit_review`.

**Alternativa considerada:** Deprecarlos y que todo sea `submit_review`.

**Razón:** Los flujos simples (approve rápido, reject con motivo) no deberían requerir aprender la tool compleja. Los wrappers dan shorthand y backward compatibility, mientras `submit_review` es la tool completa para code reviews detallados.

### Decisión 3: Naming de eventos

**Opción elegida:** `"approve" | "request_changes" | "comment"`

**Alternativa considerada:** `"approved" | "reject" | "comment"` o usar enums numéricos.

**Razón:** `request_changes` es el término que usa Gitea internamente (ReviewTypeReject mapea a `"REQUEST_CHANGES"` en la API). `"approve"` y `"comment"` son directos. Consistente con la nomenclatura de Gitea.

### Decisión 4: Naming del campo inline comments

**Opción elegida:** `comments[]` con `{path, body, line?, old_line?, commit_id?}`

**Alternativa considerada:** `inline_comments` o `code_comments`.

**Razón:** `comments` es el nombre del campo en el API de Gitea (`CreatePullReviewOptions.Comments`). Mapeo directo evita confusión.

### Decisión 5: `line` vs `position` vs `new_line_num`

**Opción elegida:** `line` (new_line_num) y `old_line` (old_line_num) separados.

**Alternativa considerada:** Usar solo `position` como GitHub.

**Razón:** Gitea distingue entre `NewLineNum` y `OldLineNum`. Usar `line` para new y `old_line` para old es más explícito y evita ambigüedad. Si solo mandas `line`, new_line_num se usa. Si mandas `old_line`, se interpreta como línea del lado izquierdo del diff.

## Enums

```typescript
// Eventos aceptados por el tool (input)
export enum ReviewEvent {
  Approve = "approve",
  RequestChanges = "request_changes",
  Comment = "comment",
}

// Estados del review (output de Gitea)
export enum ReviewState {
  Approved = "APPROVED",
  RequestChanges = "REQUEST_CHANGES",
  Comment = "COMMENT",
  Pending = "PENDING",
}
```

## API

```typescript
// Input
submit_review({
  owner: string,
  repo: string,
  number: number,
  event: ReviewEvent,                       // Approve | RequestChanges | Comment
  body?: string,                            // resumen general del review
  comments?: [{
    path: string,                           // ruta del archivo
    body: string,                           // texto del comentario
    line?: number,                          // new_line_num en el diff
    old_line?: number,                      // old_line_num en el diff
    commit_id?: string,                     // commit SHA (Gitea lo auto-resuelve si se omite)
  }],
  commit_id?: string,                       // commit SHA del head
})

// Output
{
  id: number,
  state: ReviewState,                       // APPROVED | REQUEST_CHANGES | COMMENT | PENDING
  html_url: string,
  comments?: [{ id, path, body, line }],
}
```

## Client API

```typescript
class Client {
  async submitReview(
    owner: string,
    repo: string,
    number: number,
    event: ReviewEvent,
    body?: string,
    comments?: Array<{ path: string; body: string; line?: number; old_line?: number }>,
    commitId?: string,
  ): Promise<{ id: number; state: ReviewState; html_url: string }>

  // Refactor: approve/reject usan submitReview internamente
  async approvePR(owner, repo, number): Promise<{ state: ReviewState }>
  async rejectPR(owner, repo, number, body?): Promise<{ state: ReviewState }>

  // Deprecated: inlineComment e inlineSuggestion se marcan como @deprecated
  // pero se mantienen funcionales llamando submitReview internamente
}
```

## Risks / Trade-offs

- **[Breaking change]** `inline_comment` e `inline_suggestion` se deprecan. Los clientes que las usen (como Hermes) deben migrar sus skills.
  → Mitigación: las tools se mantienen en el server pero marcadas como deprecated en la descripción. No se eliminan en v0.2.0.

- **[Performance]** Cada submit_review con inline comments puede ser pesado si hay muchos comentarios.
  → Mitigación: Gitea maneja el batch internamente como pending comments + submit. No hay límite conocido.

- **[Compatibilidad]** Si alguien ya usa `inline_comment` en producción, dejará de funcionar correctamente (ya está roto de todas formas).
  → Mitigación: es v0.2.0, breaking changes son esperados. Documentar en release notes.

## Archivos afectados

| Archivo | Cambio |
|---------|--------|
| `src/client.ts` | +submitReview(), refactor approvePR/rejectPR, deprecar inlineComment |
| `src/tools/submit-review.ts` | **NEW** — tool principal |
| `src/tools/submit-review.types.ts` | **NEW** — schemas Zod y tipos |
| `src/tools/approve-pr.ts` | Refactor para llamar submitReview |
| `src/tools/reject-pr.ts` | Refactor para llamar submitReview |
| `src/tools/inline-comment.ts` | Deprecado (marcado en descripción) |
| `src/tools/inline-suggestion.ts` | Deprecado (marcado en descripción) |
| `src/__tests__/tools/submit-review.test.ts` | **NEW** |
| `src/__tests__/tools/approve-pr.test.ts` | Actualizar mocks |
| `src/__tests__/tools/reject-pr.test.ts` | Actualizar mocks |
| `src/__tests__/client.test.ts` | +test submitReview |
| `README.md` | Actualizar tabla de tools |
| `openspec/config.yaml` | Agregar reglas para la nueva tool |
