## Context

El servidor expone 15 tools sobre PRs (lectura, creación, reviews y sus hilos) pero ninguna sobre
el estado de CI del commit revisado. Gitea publica el resultado de Actions como *commit statuses*
y ofrece un endpoint combinado: `GET /repos/{owner}/{repo}/commits/{ref}/status`, que devuelve un
`CombinedStatus` (`state`, `sha`, `total_count`, `statuses[]`).

Medido contra la instancia real (Gitea **28.4.0**, `gitea.example.com`, 14-dic-2026):

| Petición | Resultado |
|---|---|
| `GET .../commits/main/status` | 200; `state: success`, `total_count: 1`; una entrada con `context`, `status`, `description`, `target_url` |
| `GET .../commits/cb02a7c/status` (sha corto) | 200; resuelve el sha completo en `sha` |
| `GET .../commits/<commit sin CI>/status` | 200; `state: pending`, `total_count: 0`, `statuses: null` |
| `GET .../commits/<sha inexistente>/status` | 404 `object does not exist` |

El `target_url` de cada status es un path relativo del tipo `/octo/.../actions/runs/439/jobs/1284`.

## Goals / Non-Goals

**Goals:**
- Exponer el estado combinado de CI de un commit o ref (sha corto/largo, rama, tag)
- Salida compacta y estable para un agente: qué checks corrieron, cómo les fue y el veredicto combinado
- Errores con el patrón del repo (`ok` / `asToolError` con `notFoundMessage`)

**Non-Goals:**
- No crear ni cancelar checks, ni leer logs de un job
- No sustituir el estado del PR (`get_pr`): esto es el CI del commit
- No interpretar si el CI es suficiente para mergear: eso lo decide quien revisa
- No paginar: el endpoint combinado no pagina

## Human in the loop

Esta tool es de **sólo lectura**: consulta el CI y no cambia estado, no aprueba, no mergea ni
comenta. Existe para alimentar al revisor con evidencia —«hecho, no opinión»— en un flujo donde la
decisión es humana: el agente revisa y propone, la persona decide qué se publica y qué se mergea.
El techo de autonomía de tecolote sigue siendo `comment` / `request_changes`, nunca `approve`, y
el servidor no gana aquí ninguna superficie de escritura.

## Decisions

### Decisión 1: endpoint combinado de *commit status* y no la API de *checks*

**Opción elegida:** `GET /repos/{owner}/{repo}/commits/{ref}/status`.

**Alternativas consideradas y descartadas:**
- `GET /repos/{owner}/{repo}/git/commits/{sha}/statuses` o el listado de checks/runs de Actions —
  más superficie, forma distinta entre versiones y ata al consumidor a los detalles de Actions.
- Reusar `get_pr` y derivar el CI de su campo `mergeable` — no dice nada del CI: un PR con los
  checks rojos puede seguir `mergeable: true`.

**Razón:** es el contrato estable de Gitea que Actions alimenta; una petición, un objeto, y el
`state` ya viene combinado por el servidor. Verificado en 28.4.0 que devuelve los statuses de
Actions del workflow del repo (`CI / typecheck + tests + build`).

### Decisión 2: `ref` libre (sha o rama), sin validación de longitud en el cliente

**Opción elegida:** campo `ref` obligatorio (`min(1)`), que se interpola en el path tal cual.

**Alternativa considerada:** exigir sha de 40 hex y resolver la rama antes con `GET /branches/{ref}`.

**Razón:** el propio endpoint resuelve ramas, tags y shas cortos (medido con `main` y `cb02a7c`);
rechazar shas cortos en el cliente rompería un caso que el servidor ya soporta. Un ref
inexistente lo contesta Gitea con 404, que el cliente mapea a `NotFoundError`.

### Decisión 3: salida normalizada, no el JSON crudo de Gitea

**Opción elegida:** devolver
`{ref, sha, state, total_count, statuses: [{context, status, description, target_url}]}`.

**Alternativa considerada:** devolver el `CombinedStatus` completo (incluye `repository` con 65
campos, `commit_url`, `url`, y por status `id`, `creator`, `created_at`, `updated_at`).

**Razón:** el consumidor decide con `state` y con la lista `context → status`; el resto es ruido
que infla el contexto del agente. Se conserva `ref` tal como lo mandó el caller porque el `sha`
que vuelve es el resuelto, y conservar ambos deja claro qué se pidió. `target_url` se pasa tal
como lo devuelve Gitea (path relativo a la instancia), sin inventar una URL absoluta que el
cliente no conoce en este punto.

### Decisión 4: un commit sin statuses devuelve `state: "pending"` y `statuses: []`

**Opción elegida:** reportar el `state` que da Gitea (medido: `pending` cuando `total_count` es
0) y **normalizar `statuses: null` a `[]`** —Gitea devuelve `null`, no una lista vacía, cuando no
hay checks— sin convertirlo en error.

**Alternativa considerada:** sintetizar `state: "none"` cuando `total_count === 0`.

**Razón:** `none` no es un estado del contrato de Gitea; inventarlo obliga al consumidor a
aprender un valor nuevo. El agente ve `total_count: 0` y sabe que no hay checks; el spec lo deja
escrito como escenario para que nadie lo trate como «CI en verde». El `null` de Gitea es una
trampa que sólo aparece contra la API real (el mock con `[]` no la ve): el tool lo normaliza para
que el consumidor reciba siempre un arreglo.
