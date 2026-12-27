## 1. Sello de estado en el renderer

- [x] 1.1 Crear los tres SVG de sello en `assets/` con el búho de tecolote y los tonos verde/azul/rojo.
  - Verificado: `assets/seal-looks-good.svg` (`#0C4129`), `assets/seal-looks-good-with-notes.svg` (`#0E2B4A`), `assets/seal-changes-required.svg` (`#431417`), revisados en navegador sobre fondo claro y oscuro.
- [x] 1.2 Agregar al final de `renderReview` la imagen Markdown del sello según `verdict.value` y el tipo `ReviewSeal`.
  - Verificado: `src/review/render.ts` añade `---\n\n![alt](.../assets/seal-*.svg)\n` al final; `src/types/review.types.ts` define `ReviewSeal`; `src/__tests__/review-render.test.ts` cubre los tres veredictos, la posición al final y la existencia/tono de cada SVG; `pnpm typecheck`, `pnpm test` (48 archivos / 474 tests) y `pnpm build` verdes.
- [x] 1.3 Documentar el sello en README EN/ES y actualizar el spec `review-verdict` con delta `ADDED`.
  - Verificado: `README.md`/`README.es.md` con la tabla de tonos; `openspec/changes/review-seal/specs/review-verdict/spec.md`; `openspec validate --all --strict` 8/8 verde.
- [x] 1.4 Generar y embeber el diagrama de secuencia del flujo determinista (mismo estilo light/dark que el diagrama general).
  - Verificado: `assets/deterministic-flow-{light,dark}.svg` (archify `sequence` showcase; validate/deliver/check/browser-check pass, 920×1100); `<picture>` con alt y pie en `README.md` y `README.es.md`.
- [x] 1.5 Atender F-1/F-2/F-3 de review 156: URL de sellos versionada (`v<package version>`), override explícito `sealBaseUrl` (resuelto de `TECOLOTE_SEAL_BASE_URL` por el publicador), `src/version.ts` como fuente única y bump 0.2.0 consolidado en este PR (se cierra #51).
  - Verificado: `src/review/render.ts` puro recibe `options.sealBaseUrl`; `publish.ts` resuelve env; tests de default versionado, override y pureza; `serverInfo` anuncia `tecolote` + versión de `package.json`; `package.json` 0.2.0 + `CHANGELOG.md`; `openspec validate --all --strict` 8/8; typecheck/test/build verdes.
- [x] 1.6 Atender review 160 (comentarios 2170/2179/2182 + nit F-3): `alt` del sello con el commit revisado (`head_sha`), enum `ReviewSealAsset` para tipar los nombres de los SVG, scenario del commit en el spec y proposal sin referencias a `main`.
  - Verificado: `src/types/review.types.ts` con `enum ReviewSealAsset` y `ReviewSeal.asset`; `src/review/render.ts` arma `alt` con veredicto, significado y `head_sha`; test del commit revisado y tests con el enum; spec con scenario «Seal alt includes the reviewed commit»; `proposal.md` Impact actualizado al tag `v<version>` + override; `openspec validate --all --strict` 8/8; typecheck/test/build verdes.
