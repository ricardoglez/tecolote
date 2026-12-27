## Why

El cuerpo Markdown del review termina en texto plano y no da una señal visual inmediata del
resultado. En Gitea el dueño escanea varios PRs y necesita ver de un vistazo el estado
(`looks_good`, `looks_good_with_notes` o `changes_required`), y el sello con el logo del búho
también identifica al revisor como tecolote.

## What Changes

- `assets/seal-looks-good.svg`, `assets/seal-looks-good-with-notes.svg` y
  `assets/seal-changes-required.svg`: tres sellos SVG con el búho de tecolote en tonos verde,
  azul y rojo respectivamente.
- `src/review/render.ts`: al final del cuerpo, después de la última sección fija y separado por
  `---`, se agrega una imagen Markdown del sello según `verdict.value`:
  - `looks_good` ⇒ `seal-looks-good.svg` (verde, «sin hallazgos»);
  - `looks_good_with_notes` ⇒ `seal-looks-good-with-notes.svg` (azul, «con notas»);
  - `changes_required` ⇒ `seal-changes-required.svg` (rojo, «requiere cambios»).
  El `alt` describe el estado, su significado y el `head_sha` (commit que se revisa) por si la
  imagen no carga. El nombre del SVG se tipa con el enum `ReviewSealAsset`. Es determinista y sólo
  depende del Review validado; no cambia secciones, orden de hallazgos, inline comments, gate ni
  validación.
- `src/types/review.types.ts`: interfaz `ReviewSeal`, enum `ReviewSealAsset` (nombres cerrados de
  los SVG) y opciones `RenderReviewOptions` (`sealBaseUrl`).
- `src/version.ts`: `PACKAGE_VERSION` (una sola fuente leída de `package.json`) usada por
  `serverInfo` y por la URL por defecto de los sellos.
- El override de la base es una opción `sealBaseUrl` de `renderReview` (resuelta desde
  `TECOLOTE_SEAL_BASE_URL` por `publishReview` y el runner de review); el renderer sigue
  siendo función pura del review validado más esa opción explícita.
- `assets/deterministic-flow-light.svg` y `assets/deterministic-flow-dark.svg`: diagrama de
  secuencia del flujo determinista (ReviewPack → evidencia → gate pura → render con sello →
  publish y siguiente head), generado con archify; embebido en README EN/ES.
- Spec `review-verdict` (ADDED requirements «Review status seal» y «Review status seal assets»).
- README EN/ES: documenta el sello y su tabla de tonos; agrega el diagrama del flujo determinista.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `review-verdict`: nuevos requirements «Review status seal» y «Review status seal assets» para el
  sello al final del cuerpo renderizado y sus SVG.

## Impact

- `src/review/render.ts`, `src/types/review.types.ts`,
  `src/__tests__/review-render.test.ts`, `assets/seal-*.svg`, `README.md`, `README.es.md`.
- Los sellos se sirven como imagen desde `assets/` del repo canónico en el tag de release
  `v<version>` (`raw.githubusercontent.com/ricardoglez/tecolote/v<version>/assets/`), con override
  `sealBaseUrl`/`TECOLOTE_SEAL_BASE_URL` para self-hosted; el `alt` incluye veredicto, significado
  y `head_sha` del commit revisado.
