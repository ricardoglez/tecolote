## Context

`Client` expone `get`, `getText` y `post`. Gitea edita un PR con `PATCH /repos/{owner}/{repo}/pulls/{index}` y un body parcial (`EditPullRequestOption`: `title`, `body`, `state`, `base`, `assignee`…). Ya existe `create_pr` (que acepta `body` en la creación) pero no hay forma de corregir un PR abierto.

El caso de uso real: el agente abre un MR con el template del repo y luego necesita completar o corregir la descripción con la evidencia de la verificación, y a veces cerrar un PR que quedó obsoleto.

## Goals / Non-Goals

**Goals:**
- Una tool `update_pr` que edite `title`, `body` y `state` de un PR existente
- PATCH **parcial**: sólo se envían las claves presentes; un campo omitido no se toca
- Cerrar/reabrir sin cerrar y volver a abrir un PR nuevo (preserva reviews y discusión)
- Traducir errores con el mismo patrón que el resto (`asToolError`)

**Non-Goals:**
- No editar `head`/`base` (cambiar la rama de destino de un MR abierto es una decisión de git, no de metadata) — se puede agregar después
- No editar `assignee`, `milestone`, `labels`, `due_date`
- No borrar PRs (Gitea no lo permite por API para PRs; y borrar no es editar)
- No tocar `create_pr` ni las tools de review

## Decisions

### Decisión 1: Una tool `update_pr` vs tools separadas (`update_pr_body`, `close_pr`)

**Opción elegida:** Una sola tool `update_pr` con `title?`, `body?`, `state?` y la regla "al menos uno".

**Alternativa considerada:** `update_pr_body` + `close_pr` + `reopen_pr` como tools atómicas.

**Razón:** Gitea resuelve los tres campos en un solo `PATCH`; separarlas obliga a N llamadas para editar la descripción *y* cerrar, y multiplica los schemas casi idénticos. El costo es que el modelo debe leer la descripción de la tool para saber que `state` existe — barato comparado con tres tools.

### Decisión 2: `state` como enum `PrState` y no `z.enum(['open','closed'])`

**Opción elegida:** `enum PrState { Open = "open", Closed = "closed" }` en `src/types/pr.types.ts`, expuesto con `z.nativeEnum(PrState)`.

**Alternativa considerada:** union literal inline en el schema de la tool (como `stateField`, que ya usa `z.enum(['open','closed','all'])`).

**Razón:** `stateField` existe para **filtrar** en `list_prs` y acepta `all`, que no es un estado válido para escribir. Reusarlo dejaría pasar `state: "all"` a un PATCH. Un enum propio documenta el dominio de escritura y sigue la convención del repo (`ReviewEvent`/`ReviewState`), preferida sobre unions sueltas.

### Decisión 3: `body` vacío se envía, no se omite

**Opción elegida:** el payload se arma con `if (fields.body !== undefined)`, así `body: ""` **limpia** la descripción.

**Alternativa considerada:** `if (fields.body)` (truthiness), como hace hoy `createPR` con el body opcional.

**Razón:** son dos intenciones distintas: "no toques la descripción" (omitir la clave) vs "bórrala" (mandar `""`). Con truthiness la segunda es imposible y el agente no tiene forma de limpiar un texto que él mismo ensució. Es exactamente el bug clásico de PATCH parcial; por eso el test lo cubre explícitamente. En cambio `title: ""` se rechaza en el schema (`min(1)`): un PR sin título no existe.

### Decisión 4: Validación "al menos uno" en el tool, no en el client

**Opción elegida:** el tool lanza `ValidationError('Missing required fields: at least one of title, body, state')` antes de llamar al client; el client también rechaza un update sin campos por defensa.

**Alternativa considerada:** dejar que Gitea responda 422.

**Razón:** un PATCH vacío es un no-op silencioso: el agente cree que editó y no editó. Fallar temprano con mensaje propio lo hace visible; el 422 de Gitea además es genérico y no dice qué faltó.

### Decisión 5: Salida `{ number, title, state, url }`

**Opción elegida:** devolver esos cuatro campos del PR actualizado (de la respuesta del PATCH).

**Alternativa considerada:** devolver el PR completo (`get_pr` ya lo hace).

**Razón:** el agente que acaba de editar necesita confirmar el estado resultante (sobre todo si cerró), no releer el objeto entero; quien quiera el detalle llama `get_pr`. Mismo criterio que `create_pr` (`number` + `url`).

## Enums

```typescript
// src/types/pr.types.ts
export enum PrState {
  Open = "open",
  Closed = "closed",
}
```

## API

```typescript
// Input
update_pr({
  owner: string,
  repo: string,
  number: number,
  title?: string,     // min(1) si se envía
  body?: string,      // "" permitido = limpia la descripción
  state?: PrState,    // Open | Closed
})
// Al menos uno de title | body | state

// Output
{
  number: number,
  title: string,
  state: PrState,
  url: string          // html_url
}
```

## Client API

```typescript
class Client {
  // nuevo verbo, mismo pipeline de auth/timeout/retry/errores que get/post
  private async patch(path: string, body: unknown): Promise<unknown>

  async updatePR(
    owner: string,
    repo: string,
    number: number,
    fields: UpdatePrFields,   // { title?: string; body?: string; state?: PrState }
  ): Promise<{ number: number; title: string; state: PrState; html_url: string }>
}
```

## Risks / Trade-offs

- **[Riesgo] `body: ""` borra la descripción por accidente** si el modelo manda string vacío "para no cambiar nada".
  → Mitigación: la descripción de la tool y el spec dicen explícitamente que omitir la clave no toca el campo y `""` lo limpia.

- **[Riesgo] Cerrar un PR por error** deja el MR fuera del listado por defecto (`state=open`).
  → Mitigación: `state` es opcional y explícito; la respuesta devuelve `state` para que el agente lo confirme, y reabrir es el mismo `PATCH` con `Open`.

- **[Trade-off] No se puede cambiar `base`/`head`.** Cubre el 90% de los casos de "arreglar el MR"; cambiar la rama destino se resuelve con git + un PR nuevo, que es lo correcto.

- **[Trade-off] Editar la descripción no notifica a los revisores** (Gitea no genera evento de timeline por un PATCH).
  → Aceptado: si se quiere avisar, el agente usa `comment_pr` después.

## Archivos afectados

| Archivo | Cambio |
|---------|--------|
| `src/client.ts` | **+** verbo `patch()`, método `updatePR()` |
| `src/types/pr.types.ts` | **+** enum `PrState`, `prStateField` |
| `src/types/tools/update-pr.types.ts` | **NEW** — nombre, descripción, schemas Zod, tipos |
| `src/tools/update-pr.ts` | **NEW** — validación + llamada al client |
| `src/index.ts` | **+** registro en `toolRegistrations` e `inputSchemasByName` |
| `src/__tests__/tools/update-pr.test.ts` | **NEW** |
| `src/__tests__/client.test.ts` | **+** tests `updatePR` (PATCH, payload parcial, `body: ""`) |
| `src/__tests__/index.test.ts` | **+** `update_pr` en `EXPECTED_TOOL_NAMES` |
| `README.md` | **+** fila en la tabla de tools |
| `scripts/test-tool.sh` | **+** caso `update-pr` |
