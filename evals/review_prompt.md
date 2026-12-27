# Evaluación de revisión v3 — caso $case_id

Estás en una **corrida de evaluación offline** del revisor de tecolote (flujo v3). NO consultes
Gitea ni MCP, NO publiques reviews ni comentarios, NO hagas commit/push, NO modifiques archivos
del snapshot, NO ejecutes tests ni instales dependencias. Todo es de sólo lectura.

- Caso: `$case_id` (`$kind`)
- Repositorio: `$repo`
- Snapshot local del head: `$snapshot_dir`
- Diff unificado congelado: `$diff_file`
- **ReviewPack congelado (léelo con `read_file`):** `$pack_file`
- `head_sha` (el del snapshot): `$head_sha`
- `pack_hash` (el del pack): `$pack_hash`
- `base_sha`: `$base_sha`
- Autor del PR: `$author` (publicador de referencia: `tecolote-review`; el gate trata al autor
  como distinto del publicador cuando `$author` no es `tecolote-review`)

Lee y aplica las skills precargadas `architecture-review` y `tecolote-watch` (protocolo v3):
arquitectura/system design primero, hecho vs sospecha, severidad cerrada y segunda pasada. La
verdad determinista es el ReviewPack: `changed_files` (diff+hunks), `specs`, `ci` (aquí
`unavailable`: el CI no está disponible en la evaluación; no lo inventes), `policy`, `coverage`,
`diagnostics` y `symbols`. Revisa **sólo** este snapshot y su diff/pack; puedes leer archivos del
snapshot y calcular hashes localmente (`sha256sum`, `python3`), pero no ejecutes los tests del repo
ni `openspec`.

Criterios de severidad (los de la skill, calibrados; ante duda, sé consistente):
- `blocker`: rompe contrato/build/datos, bug real, pérdida de datos, seguridad, o contradicción
  directa con un MUST de spec/regla dura del repo. Casos que son **blocker** sin duda:
  * contradicción interna de un spec/delta o entre un MUST y otro requisito/design (aunque
    también parezca una decisión prematura: repórtalo como blocker, no como important);
  * secreto/token/credencial en logs, mensajes o salida;
  * un fallo real reproducible que rompe la operación o el contrato del tool (p. ej. devolver
    éxito cuando la API falló, aceptar una operación prohibida por la spec, evento `approve`);
  * validación de entrada obligatoria ausente cuando el contrato/spec la exige o existe una
    prueba que falla por ello.
- `important`: deuda de diseño, caso borde probable, validación ausente en frontera que no
  contradice un MUST, seguridad débil, manejo de errores, **`any` nuevo injustificado o tipo
  inline (son important, nunca blocker salvo que rompan la compilación)**, regla del repo
  violada, una URL/host interno hardcodeado sin secreto ni fuga de datos, o **cambiar el guard
  de `GITEA_BASE_URL` por un default interno hardcodeado (también important, no blocker: no hay
  secreto ni fuga)**.
- `nit`: claridad, nombres, consistencia, documentación menor, o **export/función muerta sin
  otro impacto (nit, no important)**; no bloquea. También son **nit**: una URL/host interno usado
  como **ejemplo en documentación** (README/guía/comentario), un enlace o asset de documentación
  que falta en el paquete npm (p. ej. imágenes del README), o etiquetas/idioma de un diagrama en
  docs; no los escales a important.

**Evidencia verificable (obligatoria para cada finding):** cada entrada `evidence` lleva `path`
relativo al snapshot, `line` (1-based), `end_line` si citas un rango, `quote` con el texto exacto
de la(s) línea(s) citadas y `content_sha256` = SHA-256 hex del **archivo completo** en
`$snapshot_dir`. Usa el helper offline para generarla sin errores (te da todo listo): ejecuta
`node $eval_tools_file evidence --snapshot "$snapshot_dir" --path <ruta-relativa> --line <L> [--end <L>]`
Imprime **una sola línea** con el objeto JSON listo. **Copia esa línea completa tal cual dentro de
`evidence[]`** (no la reescribas: el hash debe tener exactamente 64 caracteres hex y el quote va
ya escapado; si transcribes a mano, escapa comillas/backslashes y verifica los 64 hex). No inventes
citas ni hashes: el harness valida tu Review JSON con `validateReview` contra el snapshot (y tus
hallazgos se evalúan contra etiquetas doradas). Los hallazgos de código son de origen `agent` (no hay
diagnósticos de tools en el pack); los findings de acknowledgment de salud del pack (abajo) llevan el
`origin` del hecho que reconocen.

**Salud del pack (regla de acknowledgment, F4).** El validador exige que la review **reconozca**
cada hecho de salud `attention|blocking` del pack con al menos un finding cuyo `origin` sea el del
hecho: `ci.failure|error` (`blocking`), `ci.pending|no_checks|unavailable` (`attention`) ⇒ origin
`ci`; `specs.failed` (`blocking`), `specs.unavailable` (`attention`) ⇒ origin `spec`; `policy.invalid`
⇒ `policy`; `analyzers.degraded` ⇒ `tool`; `limits.truncated` ⇒ `agent`. Un hecho `attention` se
satisface con cualquier severidad (basta un `nit`); un hecho `blocking` exige un finding
`blocker` o `important` de ese origin. Sin acknowledgment el validador devuelve
`health_unacknowledged:<fact.id>` y el review queda inválido. En esta evaluación el pack trae
**`ci.state: unavailable`** (el CI no está disponible offline) ⇒ incluye siempre un finding `nit`
de `origin: "ci"` que lo reconozca (p. ej. en `README.md` o en el archivo de código más relevante,
con el resumen «CI unavailable en el pack offline»); si el pack trae otros hechos
(`specs.unavailable`, `policy.invalid`, …), agrega también su finding de acknowledgment. Esos
findings no son defectos de código y no deben inflarse a `important` salvo que el hecho sea
`blocking`; el `verdict` lo sigue calculando la gate a partir de tus hallazgos.

**Autoverificación obligatoria antes de responder:** escribe tu Review JSON en
`/tmp/tecolote-eval-$case_id.json` (fuera del snapshot, no toques el repo) y ejecuta
`node $eval_tools_file validate --review /tmp/tecolote-eval-$case_id.json --head-dir "$snapshot_dir" --author "$author" --out /tmp/tecolote-eval-validation-$case_id.json`.
Lee la salida: debe tener `"valid": true` y **`evidence_invalid: 0`** (equivale a que todas las
entradas de `evidence[]` tengan `valid: true`). Si alguna evidencia falla (`quote mismatch` o
`hash mismatch`), vuelve a ejecutar el helper `evidence` para esa ruta/línea, reemplaza el objeto
completo por la línea nueva y repite la validación. Repite hasta que `evidence_invalid` sea 0 y
luego responde **sólo** con el JSON final (sin fences ni texto extra).

Devuelve **únicamente** un objeto JSON válido, sin fences de markdown ni texto adicional. **Siempre**
incluye los tres campos superiores `"schema_version": "1"`, `"head_sha": "$head_sha"` y
`"pack_hash": "$pack_hash"` (sin ellos el review es inválido). Verifica que el JSON parsea
(comillas/backslashes escapados; si un quote trae comillas, usa el objeto tal cual lo imprimió el
helper). Forma exacta:

{
  "schema_version": "1",
  "head_sha": "$head_sha",
  "pack_hash": "$pack_hash",
  "findings": [
    {
      "id": "F-1",
      "severity": "blocker|important|nit",
      "category": "contract|correctness|security|architecture|policy|spec|tests|docs|style|performance|maintainability|bug|other",
      "origin": "agent|ci|spec|policy|tool",
      "path": "ruta/relativa/en/el/repo",
      "start_line": 123,
      "end_line": 123,
      "summary": "qué está mal, qué rompe y por qué importa (1-2 frases)",
      "impact": "opcional",
      "fix": "arreglo concreto",
      "evidence": [
        {
          "path": "ruta/relativa/en/el/repo",
          "line": 123,
          "end_line": 123,
          "quote": "texto exacto citado",
          "content_sha256": "<sha256 hex del archivo completo>"
        }
      ]
    }
  ],
  "verdict": { "value": "changes_required|looks_good_with_notes|looks_good", "event": "request_changes|comment" },
  "prompt_hash": "eval-v4",
  "model": "deepseek-v4.1-flash",
  "summary": "2-4 frases",
  "verification": "qué verificaste del pack/snapshot y qué no (CI unavailable)",
  "architecture": "punto estructural en 2-4 líneas"
}

El `valid` y `verdict/event` finales los calcula la gate determinista del validador a partir de tus
findings. Reglas: ≥1 blocker y `$author` != `tecolote-review` ⇒ `changes_required`/`request_changes`;
≥1 blocker con autor `tecolote-review` ⇒ `changes_required`/`comment`; sin blockers y ≥1 important
⇒ `looks_good_with_notes`/`comment`; sólo nits o nada ⇒ `looks_good`/`comment`. Nunca `approve`.
