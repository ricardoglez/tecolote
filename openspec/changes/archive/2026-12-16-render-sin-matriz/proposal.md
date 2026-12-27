## Why

Los reviews publicados cargan una sección «Matriz de requisitos» que vuelca una línea por
requirement de OpenSpec. En PRs con specs es un bloque largo que nadie lee en el review y
alarga el cuerpo que el dueño revisa en corto. Los requirements ya viven en el `ReviewPack`
(`pack.specs.requirements`) y son evidencia para el revisor al validar citas; no necesitan
repetirse en el Markdown publicado.

## What Changes

- `src/review/render.ts`: el renderer deja de emitir la sección `Matriz de requisitos` y se
  eliminan los helpers que sólo existían para ella (`formatRequirements`,
  `compareRequirements`, `collectRequirements`).
- `RenderReviewOptions` desaparece (y `renderReview` pierde el parámetro `options`); la
  interfaz `PublishReviewOptions` y `publish.ts` dejan de acarrear `renderOptions`. El renderer
  sólo depende del Review validado.
- Spec `review-verdict` (MODIFIED, requirement «Required renderer sections»): las secciones
  fijas son Resumen, Verificación, Hallazgos, Arquitectura / system design y No revisado; el
  renderer no renderiza matriz de requisitos.
- El `ReviewPack` no cambia: `specs.requirements` sigue siendo la evidencia del revisor y de la
  validación.

## Capabilities

### Modified Capabilities

- `review-verdict`: el cuerpo renderizado ya no incluye la matriz de requisitos.

## Impact

- `src/review/render.ts`, `src/types/review.types.ts` (`RenderReviewOptions`),
  `src/__tests__/review-render.test.ts`; sin cambios en el pack, la validación, la gate ni la
  caché.
- El skill del perfil revisor (`tecolote-watch`) deja de pedir la relectura de la matriz.
