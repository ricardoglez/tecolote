# Brief — Revisión de arquitectura de tecolote (20-dic-2026)

Contexto: **tecolote** es un servidor MCP + revisor de PRs para Gitea/Forgejo (Node/TypeScript, pnpm, 18 tools MCP, CLI `tecolote-review-pack`, subcomandos `review` y `watch`). Este worktree es un snapshot congelado de `main` (`236792e`, 18-dic-2026), **read-only**.

Lee primero: `AGENTS.md`, `README.md`, `openspec/specs/` (specs canónicos), lo que quede en `openspec/changes/`, `docs/`, `evals/`, `package.json`, y después el código en `src/`.

Tu trabajo: revisión de **ARQUITECTURA** (no de seguridad: ya hay auditoría aparte). Dimensiones obligatorias:

1. **Mapa de capas y dirección de dependencias**: `client` → `tools` → `review/{pack,validate,gate,render,publish,cache,analyzers}` → `worktree/specs/ci/policy/symbols`; ciclos, acoplamiento, módulos que se saltan capas.
2. **Frontera determinista vs LLM**: el contrato `ReviewPack` / `Review` JSON / gate / renderer — ¿dónde se cuela no-determinismo, dónde depende el resultado del prompt o del modelo?
3. **Contratos de las 18 tools MCP**: validación de entrada, tipos de salida, consistencia entre tools, errores.
4. **Estado y concurrencia**: watch por `head.sha`, lock, caché por `pack_hash`, idempotencia.
5. **Errores y degradación**: `unavailable` / `pack-error` / timeouts — ¿se propagan con contexto o se tragan?
6. **Drift entre specs `openspec` y código**.
7. **Hotspots de complejidad y duplicación**: archivos/funciones más grandes, lógica repetida.
8. **Qué está BIEN y no se debe romper**: decisiones deliberadas que un refactor ingenuo rompería.
9. **Propuestas**: máximo ~10, priorizadas, cada una con impacto, esfuerzo (S/M/L), riesgo y archivos que tocaría.

Formato de salida (Markdown, en español, por stdout — NO escribas archivos):
- Resumen ejecutivo (5–10 líneas).
- Hallazgos: uno por bloque, con id (`A-1`, `A-2`…), severidad (alta/media/baja), evidencia `archivo:línea` (cita real del código; si no pudiste verificarlo, dilo), impacto arquitectónico, propuesta concreta.
- Lo que está bien.
- Propuestas priorizadas.
- Lo que no revisaste y por qué.

Reglas duras:
- NO edites archivos, NO corras comandos de shell, NO hagas commits. Eres read-only.
- Cada hallazgo cita `archivo:línea` verificable en este worktree. No inventes rutas, símbolos ni comportamiento: si no lo leíste, no lo afirmes.
- Distingue hecho (leído en el código) de hipótesis (a verificar).
- Nada de relleno: cada punto debe referirse a este repo.
- Si el código y el spec se contradicen, dilo explícitamente.
