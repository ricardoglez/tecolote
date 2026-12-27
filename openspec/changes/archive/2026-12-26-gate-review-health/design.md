## Context

`computeVerdict(findings, author, publisher)` es puro y sólo ve findings: un CI rojo, specs sin
ejecutar, policy inválida, analyzer degradado o diff truncado no cambian su resultado. La validación (`validateReview`) ya recibe el contexto e identidad del pack v2
(`mergeBase`, `diagnostics`, `source_hash`/`evidence_hash`) y `expectedPackHash` en v1, pero no el
pack completo: cablear `options.pack` es parte de este change. Con el pack a la vista, el lugar
natural para exigir que la review **reconozca** la salud del pack es el validador, no la gate ni el
renderer.

## Goals

- Que ningún pack con hechos de salud `attention|blocking` produzca `looks_good` en silencio:
  el Review debe llevar findings del `origin` correspondiente.
- Que un analyzer roto o truncado (`parse_failed`) nunca cuente como «limpio» y que los
  diagnósticos no sobrevivan al truncado de archivos.
- Mantener la gate pura con 3 veredictos y el renderer v1 byte-idéntico.

## Non-Goals

- Veredictos nuevos, cambios a `computeVerdict` y renderer v1 (byte-idéntico); la publicación validada de F3 recibe el cableado de `options.pack` y el re-chequeo de salud del hit de caché (D4/D4b), sin cambiar su contrato de estados, idempotencia ni marcador.
- Tienda/caché durables (F6) o checks nuevos en el pack.

## Decisions

### D1 — La salud se calcula en el validador, no en la gate

`computePackHealth(pack: ReviewPack | ReviewPackV2): PackHealth` es una función pura sin I/O ni
reloj (dos llamadas con el mismo pack devuelven el mismo objeto) y funciona con ambos packs: los
campos que mira (`ci`, `specs`, `policy`, `limits`, `coverage`, `diagnostics`) existen en v1 y en
v2, así que la regla cubre también los Reviews v1 remotos. `validateReview` la llama sólo cuando
`options.pack` está y exige el acknowledgment; `computeVerdict` no cambia de firma ni ve el pack.

- *Alternativa descartada:* meter la salud en `computeVerdict`. Rechazada: la gate dejaría de ser
  pura sobre findings (tendría que recibir el pack), cambiaría de firma y los 3 veredictos
  quedarían contaminados por hechos observados; además el histórico de tests de la gate se mueve.

### D2 — Señales, niveles y origen exigido

| Hecho (`fact.id`) | Nivel | `required_origin` | Condición en el pack |
| --- | --- | --- | --- |
| `ci.failure` | `blocking` | `ci` | `ci.state` es `failure` o `error` |
| `ci.pending` | `attention` | `ci` | `ci.state` es `pending` |
| `ci.no_checks` | `attention` | `ci` | `ci.state` es `no_checks` |
| `ci.unavailable` | `attention` | `ci` | `ci.state` es `unavailable` |
| `specs.failed` | `blocking` | `spec` | `specs.status` es `ran` y `specs.validation.exit_code` es no nulo y ≠ 0 |
| `specs.unavailable` | `attention` | `spec` | `specs.status` es `unavailable`, o `ran` con `validation.exit_code` nulo (timeout/señal) — no es veto duro |
| `policy.invalid` | `attention` | `policy` | `policy.status` es `invalid` |
| `analyzers.degraded` | `attention` | `tool` | alguna entrada de `coverage.analyzers` es `timed_out`, `parse_failed` o `unavailable` |
| `limits.truncated` | `attention` | `agent` | `limits.truncated` es `true` |

`PackHealth.level` es `blocking` si hay algún hecho `blocking`, `attention` si hay algún
`attention`, `ok` si no hay hechos. El orden de `facts` es fijo (el de la tabla).

- *Alternativa descartada:* niveles por umbral numérico o por severidad de finding. Rechazada: los
  hechos son booleanos observables; un umbral inventa política.

### D3 — Acknowledgment: qué finding satisface cada nivel

- Hecho `attention`: basta un finding del Review con `origin === fact.required_origin` (cualquier
  severidad, `nit` incluida). Así el revisor puede decir «vi que el CI estaba pendiente» sin
  declarar un blocker.
- Hecho `blocking`: exige un finding `blocker` o `important` de ese `origin`.
- Faltante ⇒ error de validación `health_unacknowledged:<fact.id>` (un error por hecho) y
  `valid: false`. Los findings no se degradan ni se reescriben: la regla sólo añade errores.

- *Alternativa descartada:* exigir `blocker|important` para todo hecho. Rechazada: convertiría
  `ci.pending` en veto duro y rompería evals offline legítimos (`ci: unavailable`).

### D4 — Exención local

Sin `options.pack` (p. ej. `worktree_path`, validación local) la regla no se aplica; ese camino ya
devuelve `publishable: false` y no publica. En los caminos remotos el change **sí cablea**
`options.pack`: `validate_review` y el pipeline de F3 (`preparePublication`) le pasan el pack que ya
construyen — v1 o v2 según el Review.

**Hit de caché (D4b).** El pipeline de F3 reutiliza una review validada de la caché sin volver a
llamar a `validateReview`; si sólo cambió el `evidence_hash` (p. ej. CI pasó a `failure`) la review
cacheada podría publicarse como `looks_good` sin reconocer la salud actual. Por eso, antes de
usar un hit, el pipeline SHALL calcular `computePackHealth(pack actual)` y verificar el
acknowledgment contra los findings de la review cacheada con la misma regla; si no se satisface,
el hit se descarta y el Review sigue el camino normal de validación (que falla con
`health_unacknowledged:<fact.id>`). La prosa congelada de la caché no exime de la salud del pack
actual; por eso el delta incluye `review-publication` (su requisito de caché gana la excepción: un
hit se descarta si los findings cacheados no reconocen la salud del pack actual).

### D5 — Relajación por policy sólo para `attention`

`policy.rules` es una lista de strings opacos; se reserva el prefijo `health.relax:<fact.id>`
(p. ej. `health.relax:ci.pending`). Un hecho `attention` relajado se queda en el pack pero deja de
exigir acknowledgment (`required_origin` se conserva informativo). Un hecho `blocking` NO puede
relajarse: `health.relax:ci.failure` se ignora.

- *Alternativa descartada:* un bloque `health:` nuevo en `.tecolote.yaml`. Rechazada: cambia el
  esquema de la policy (v1 cerrado) y obliga a tocar parser y `source_hash`; las reglas string ya
  existen para esto.

### D6 — `parse_failed` y diagnósticos limitados a los archivos conservados (ARQ-12)

`CoverageStatus` gana `parse_failed`. Un analyzer cuyo stdout no parsee —documento JSON (eslint,
knip, dependency-cruiser) o stream JSON-lines (ast-grep) — o venga truncado se reporta
`parse_failed` con reason, y sus diagnósticos no se usan; nunca `ran` con cero diagnósticos. `tsc`
queda fuera (salida de texto, no JSON). Después del truncado de archivos, los diagnósticos se
filtran a los `path` que quedan en `changed_files`; `changed_files.length + limits.omitted.length`
da el total de archivos cambiados sin truncar y las entradas de `coverage` no cambian.

### D7 — Evals y baseline v4

Se re-corre el set dorado con la regla: los packs offline (`ci: unavailable`) piden acknowledgment
y el veredicto típico se mueve de `looks_good` a `looks_good_with_notes` (o el Review añade el
finding `origin: ci`). Se documenta como **cambio de gate/versión**, no como regresión del modelo,
y se re-simula el caso histórico #39 (`CI pending → looks_good`) demostrando que ahora requiere
acknowledgment.
