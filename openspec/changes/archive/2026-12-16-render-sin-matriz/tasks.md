## 1. Renderer sin matriz

- [x] 1.1 Quitar la sección `Matriz de requisitos` de `renderReview`, sus helpers y toda la opción que sólo la alimentaba (`RenderReviewOptions`, `renderOptions`).
  - Verificado: `src/review/render.ts` sin `formatRequirements`/`compareRequirements`/`collectRequirements` ni parámetro `options`; `RenderReviewOptions` eliminado de `src/types/review.types.ts` y `renderOptions` fuera de `PublishReviewOptions`/`publish.ts`; `src/__tests__/review-render.test.ts` con caso negativo «no renderiza matriz de requisitos (los requirements no son entrada del renderer)»; `pnpm typecheck`, `pnpm test`, `pnpm build` verdes.
- [x] 1.2 Actualizar el spec `review-verdict` y el prompt del revisor que pedía releer la matriz.
  - Verificado: delta `MODIFIED Requirements` en `specs/review-verdict/spec.md`; skill `tecolote-watch` del perfil revisor sin la matriz en la segunda pasada; `openspec validate --all --strict` verde.
