# Brief — FASE 2: refactor de arquitectura de tecolote (20-dic-2026)

Contexto: **tecolote** es un servidor MCP + revisor de PRs para Gitea/Forgejo (Node/TypeScript, pnpm, 18 tools MCP, CLI `tecolote-review-pack`). Este worktree es el snapshot congelado `main` `236792e` (18-dic-2026), **read-only**.

En la fase 1, dos revisores independientes produjeron **19 hallazgos consolidados** (ARQ-1..ARQ-19) con evidencia `archivo:línea`, 10 propuestas priorizadas y una lista de "**qué está bien / no romper**". Está en el archivo adjunto `hallazgos-consolidados.md` (léelo completo) y en `hallazgos-consolidados.md` en la raíz de este worktree.

## Tu tarea (diseño, read-only, sin tocar código)

Propón un **refactor de arquitectura de tecolote usando design patterns avanzados** que permita **escalar la arquitectura** y **mejorar el producto final**, atacando los hallazgos consolidados. El entregable es un documento de diseño, no código.

1. **Validación de los hallazgos altos** (ARQ-1..ARQ-5, y cualquiera otro que consideres estructural): confirma, corrige o rechaza cada uno contra el código real de este worktree, con evidencia `archivo:línea`. Si un hallazgo está mal o exagerado, dilo.
2. **Arquitectura objetivo**: componentes y fronteras, quién es dueño de cada responsabilidad, dirección de dependencias, contratos explícitos, dónde vive el determinismo. Incluye un diagrama ASCII.
3. **Patrones**: para cada patrón que propongas (p. ej. ports & adapters, pipeline por etapas, command/query separation, máquina de estados explícita, repository/unit-of-work, registry de plugins, outbox/idempotencia, result types, composition root, etc.) di: qué ARQ cierra concreto, qué compra, qué cuesta (complejidad, riesgo de migración) y cuándo NO usarlo. **Nada de patrones porque sí**: cada uno debe mapear a un hallazgo nombrado o a una necesidad real de escala de ESTE repo.
4. **Diseño a nivel spec**: los tipos/interfaces nuevas o cambiadas (firmas, no implementación completa), las tools MCP o comandos nuevos/cambiados, y los specs/cambios de OpenSpec afectados. Di qué se mantiene por compatibilidad deliberada (`submit_review.approve`, tools deprecated) y qué rompe a propósito.
5. **Plan de migración por fases**: el paso más pequeño que ya da valor primero, secuencia, qué es reversible, cómo se verifica cada paso (tests/evals/gate) y qué harías primero.
6. **Trade-offs y riesgos**: qué se vuelve más pesado, cómo mantener puro el núcleo determinista y simple la gate, qué pasa con el rendimiento a escala (tamaño de repo, concurrencia, muchos PRs), y qué **NO** se toca (usa la lista "qué está bien / no romper").

## Formato de salida

Markdown, en español, **por stdout** — NO escribas archivos, NO corras comandos de shell, NO edites nada. Cada afirmación sobre el código actual cita `archivo:línea` verificable en este worktree. Distingue **hecho** (leído en el código) de **hipótesis**. Sin relleno: cada punto se refiere a este repo. Si el código y el spec se contradicen, dilo.
