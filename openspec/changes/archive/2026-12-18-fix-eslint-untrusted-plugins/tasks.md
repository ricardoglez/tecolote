# Tasks: analizadores sin confiar en el PR (TC-01)

Referencia: `~/security-audit/reports/2026-12-18-reporte-ciberseguridad.md` (TC-01).

## 0. Prerrequisitos

- [x] 0.1 Ricardo aprueba este spec antes de escribir código (merge del MR es la aprobación formal)
  (evidencia: PRs #59/#60 (1.1–1.3) y #61 (tarea 2) mergeados a `main` el 2026-12-18)

## 1. Config/plugins de ESLint

- [x] 1.1 RED: tests de regresión con fixtures — plugin malicioso (`node_modules/eslint-plugin-evil`
      + `"plugins":["evil"]`), parser malicioso (`"parser":"evil-parser"`) y head con
      `node_modules/` — que verifiquen `skipped` en `coverage` con razón y que no se crea el marcador
      (tests: «fixture plugin malicioso…», «parser malicioso…», «head con node_modules/ en la raíz ⇒ skipped…» en `review-analyzers-eslint.test.ts`)
- [x] 1.2 GREEN: adapter corre sólo reglas core + `espree`; cualquier module specifier
      (`plugins`/`extends`/`parser`/`processor`) del PR o `node_modules/` en el head → `skipped` con
      razón, sin ejecutar ESLint; no ejecuta binarios del worktree
      (tests: «config JSON con plugins/parser/extends npm o de otro paquete ⇒ skipped unsafe…», «no inyecta binario ni PATH del worktree…»)
- [x] 1.3 Casos válidos con config de datos y reglas core siguen reportando diagnósticos
      (tests: «config core válida… ⇒ ran con diagnósticos», «head con package.json + .eslintrc.json con reglas core (sin node_modules) ⇒ runner invocado y ran»)

## 2. Token fuera del clone

- [x] 2.1 RED: test de `worktree.ts` que falle si `.git/config` contiene `GITEA_TOKEN` y si el
      entorno de analizadores lo recibe
  (evidencia: RED real 4 failed/5 passed en `review-worktree.test.ts`; el de integración mostró
  `url = http://***@127.0.0.1:<puerto>/repo.git` en `.git/config`. `sanitizeAnalyzerEnv` ya tenía
  su test en `review-analyzers-exec.test.ts`)
- [x] 2.2 GREEN: clone/fetch con credencial sólo en entorno (`http.extraHeader`) o remote reescrito
      sin token; `.git/config` limpio; `sanitizeAnalyzerEnv` verificado
  (evidencia: `gitAuthEnv()` + `GIT_CONFIG_COUNT/KEY_0/VALUE_0` en el env de `runGit`; clone con el
  `source` pelado; test de integración con dumb HTTP local verde — `.git/config` sin token, server
  recibe `Authorization: Basic` — y unitarios de `gitAuthEnv`; `pnpm test` 494/494)

## 3. Verificación

- [x] 3.1 `pnpm test` y `pnpm build` verdes; fixture local re-ejecutado (PoC sin efecto)
  (evidencia: `pnpm test` 494/494 (48 archivos), `pnpm typecheck` y `pnpm build` exit 0; adapter
  contra `~/security-audit/2026-12-17/poc/tecolote-eslint-node_modules` →
  `available: false / skipped "unsafe eslint config content"` y `run` skipped; el marcador del PoC
  no cambió)
- [x] 3.2 Re-scan `scan-secrets.sh` / `scan-sast.sh` / `scan-deps.sh` sobre el SHA corregido
  (evidencia: worktree `bfd9e89` → `runs/tecolote/20261218-1215-fixes-tc01/artifacts/`: gitleaks
  `[]` (0), semgrep 0, trivy 2C/13H/28M/4L igual que antes — los advisories de deps se atienden en
  #56 parte 2)

## 4. Cierre

- [x] 4.1 Anotar el resultado del fix en el reporte/issue correspondiente y desbloquear la mención
      de TC-01 en `redesign-2026` tasks 5.1 (prerrequisito de ciberseguridad del portfolio)
  (evidencia: `~/security-audit/reports/2026-12-18-reporte-ciberseguridad.md` §10 con la tabla de
  fixes y PRs — tecolote #60/#61/#62; `redesign-2026/tasks.md` bullet «Prerrequisito de
  ciberseguridad» actualizado con estado 2026-12-18, rama `docs/security-5.1-estado-ciber-v2`)
