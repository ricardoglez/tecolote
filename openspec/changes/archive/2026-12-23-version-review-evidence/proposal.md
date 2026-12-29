## Why

La revisión de arquitectura local del autor (fuera del repo; rama `archivo-redactor`) dejó
abiertos tres hallazgos que F1 no podía cerrar:

- **ARQ-3** — el `ReviewPack` v1 no permite que un `Review` cierre contra su evidencia: no hay
  hashes de contenido por archivo, no hay lado `old` para archivos borrados y el `content_sha256`
  de cada evidencia no se ata a un hash de archivo del pack. Sin eso, un cliente sólo-MCP no puede
  producir evidencia completa (ni citar una línea borrada).
- **ARQ-6** — `pack_hash` v1 mete `ci` (volátil: `pending`→`success` cambia el hash) y no
  distingue policies inválidas entre sí (colapsa dos `.tecolote.yaml` rotos distintos al mismo
  hash). Un hash que cambia por el estado de CI y no cambia por el contenido de la policy no sirve
  para atar una publicación.
- **ARQ-7** — la evidencia no está ligada al finding (un finding `important` sin evidencia válida
  se publica inline igual), y el renderer emite un inline por finding aunque compartan
  `(path, line)`, contra el contrato "non-overlapping" del README.

Este change es la fase **F2 `version-review-evidence`** del plan de integración local del autor (fuera del repo): hashes
explícitos (dos), contenido por archivo con lado `old`, una tool acotada para consultar evidencia,
reglas estrictas de evidencia v2 y el inline agrupado por `(path, side, line)`.

## What Changes

- **Contratos v2** (`src/types/review.types.ts`): `PackVersion.V2`, `ReviewSchemaVersion.V2`,
  `ReviewPackV2` con `source_hash` + `evidence_hash`, `ChangedFileV2` con
  `head_content_sha256`/`merge_base_content_sha256`, `ReviewPolicyV2` con `source_sha256`,
  `EvidenceV2` con `side: 'new'|'old'`, `FindingV2` con `diagnostic_fingerprint?` y `ReviewV2`
  sin `verdict` declarado. Los tipos v1 quedan intactos.
- **Dos hashes** (`src/review/hash.ts`, `src/review/pack.ts`): `source_hash` sobre el contenido del
  PR (sin `ci`, con `policy.source_sha256`), `evidence_hash` sobre la evidencia observada (`ci`,
  `specs.validation`, `coverage`, `diagnostics`, `analyzers`, `truncated`). `pack_version: v2` es
  opt-in; v1 sigue siendo el default y su `pack_hash` queda congelado.
- **Hashes de contenido** (`src/review/pack.ts`, `src/review/policy.ts`): por archivo cambiado,
  hash del blob en head y en merge-base (`null` cuando no existe en ese lado); hash del
  `.tecolote.yaml` crudo.
- **Tool `get_review_evidence`** (`src/tools/get-review-evidence.ts`, capability nueva
  `review-evidence`): consulta acotada de hasta 50 rangos (máx. 400 líneas cada uno) con
  `side: new|old`, devuelve `quote`, `content_sha256` y la identidad del snapshot (`head_sha`,
  `source_hash`). Tools 18 → 19.
- **Reglas de evidencia v2** (`src/review/validate.ts`): `important` sin evidencia válida baja a
  `nit` (nunca inline); `blocker`/`important` de origen `tool|policy` exigen
  `diagnostic_fingerprint` que coincida con un diagnóstico del pack; al menos una evidencia ancla
  el `path` y el rango principal del finding; evidencia `side:'old'` se verifica contra
  merge-base; un finding fuera del diff no genera inline.
- **Inline agrupado** (`src/review/render.ts`): un comentario por `(path, side, line)` con todos
  los cuerpos en orden canónico; `old` no colisiona con `new`; render v1 byte-idéntico.
- **Specs y docs**: deltas en `review-pack` y `review-verdict`, capability nueva `review-evidence`;
  README EN/ES y CHANGELOG.

## Capabilities

### New Capabilities

- `review-evidence`: tool `get_review_evidence` para consultar la evidencia exacta del snapshot
  (rango acotado, lado `new`/`old`, identidad del snapshot) y la identidad del fingerprint de
  diagnóstico que ata un finding de herramienta a su diagnóstico del pack.

### Modified Capabilities

- `review-pack`: pack v2 con `source_hash`/`evidence_hash`, hashes de contenido por archivo en head
  y merge-base y `policy.source_sha256`; `pack_version: v1|v2`.
- `review-verdict`: `Review` v2 sin `verdict` declarado, verificación de evidencia con `side` y
  contra merge-base, reglas de evidencia v2 (anclaje, fingerprint, downgrade a `nit`) e inline
  agrupado por `(path, side, line)`.

## Impact

- Código: `src/types/review.types.ts`, `src/review/hash.ts` (nuevo), `src/review/pack.ts`,
  `src/review/policy.ts`, `src/review/validate.ts`, `src/review/render.ts`,
  `src/tools/get-review-evidence.ts` (nuevo), `src/types/tools/get-review-evidence.types.ts`
  (nuevo), `src/index.ts` (registry 18 → 19), tests por tarea.
- Docs: `README.md`, `README.es.md`, `CHANGELOG.md`, specs vía delta.
- Ruptura: ninguna en v1 — `pack_version` v2 y `Review` v2 son opt-in; el `pack_hash` v1 y el
  render v1 no cambian. Un Review v2 no puede declarar `verdict` (lo calcula la gate).
- Reversible: parcial — apagar v2 devuelve el comportamiento actual; v1 queda congelado y legible.
