# Revisión de arquitectura de tecolote — 20-dic-2026

Documentos de la revisión de arquitectura (sólo diseño, **read-only**, sin tocar código) hecha con
dos modelos de OpenCode Go sobre el snapshot `main` **`236792e`** (18-dic-2026).

> **Guardrails de estas ramas**: son ramas de documentación, **no se mergean a `main`** y **no se
> pushean al espejo público de GitHub** mientras los hallazgos no estén decididos/arreglados (ARQ-1
> describe una ruta de publicación que permite `approve` sin gate). Viven sólo en Gitea (`origin`).

## Estructura

| Archivo | Qué es |
|---|---|
| `brief/fase1-brief.md` | Brief de la fase 1: revisión de arquitectura en 9 dimensiones (hallazgos con `archivo:línea`, propuestas, qué no romper) |
| `brief/fase2-brief.md` | Brief de la fase 2: validar hallazgos altos y proponer refactor con design patterns para escalar |
| `brief/architect.agent.md` | Agente opencode v2 read-only usado (`architect`): deny edit/write/patch/shell/bash/subagent/task/webfetch/websearch/external_directory |
| `hallazgos-consolidados.md` | Unión deduplicada de los dos revisores: 19 hallazgos (ARQ-1..ARQ-19), 10 propuestas priorizadas, qué está bien / no romper, verificación y lo no revisado |
| `fase1/[modelo].md` | Reporte crudo de la fase 1 de ese modelo |
| `fase2/[modelo].md` | Reporte crudo de la fase 2 de ese modelo (validación de ARQ-1..5 + refactor propuesto) |
| `comparativa-modelos.md` | Comparativa glm-5.3 vs kimi-k3.1-pro (fase 1): tiempo, tool calls, tokens, costo, allowance, pros/cons y veredicto |
| `comparativa-fase2.md` | Comparativa de los dos refactors (fase 2): coincidencias, diferencias (ARQ-4: acknowledgment vs `incomplete`; identidad; evidencia; hash), pros/cons y veredicto híbrido |
| `PLAN-INTEGRACION.md` | **Plan de implementación integrador** (rama `archivo-redactor`): decisiones I-1..I-9 (ARQ-4 = acknowledgment), arquitectura objetivo, mapa ARQ→fase→change, 6 fases (F0..F6) como changes de OpenSpec con tareas TDD y criterios de aceptación, protocolo de ejecución, riesgos y qué no se toca |

## Cómo se corrió

```bash
# snapshot congelado (worktree desechable, ya borrado)
git worktree add --detach ~/repos/tecolote-refactor-review 236792e
# agente project-local en <worktree>/.opencode/agents/architect.md (ver brief/architect.agent.md)
cd ~/repos/tecolote-refactor-review
opencode run --agent architect --model opencode-go/<modelo> --standalone --auto \
  --format json -f brief-fase1.md "Ejecuta la revisión descrita en el brief adjunto." \
  > <out>/<modelo>.jsonl
```

Los reportes salen por **stdout** (el agente nunca escribe archivos). Muestra de 7 afirmaciones de la
fase 1 verificada a mano contra el código (todas ciertas); lo no verificado queda marcado como
hipótesis en `hallazgos-consolidados.md`.

## Estado

- **Fase 1 (20-dic-2026)**: completa — glm-5.3 y kimi-k3.1-pro; 19 hallazgos consolidados; comparativa hecha.
- **Fase 2 (20-dic-2026, noche)**: completa — ambos modelos validaron ARQ-1..5 (confirmados) y propusieron
  su refactor; reportes en `fase2/` y comparativa en `comparativa-fase2.md`. Allowance Go: 72% → 74%
  (+2 pts por las dos corridas; la fase 1 costó +3 pts).
- **Plan de integración (21-dic-2026)**: `PLAN-INTEGRACION.md` — plan de implementación híbrido con
  decisión de Ricardo (ARQ-4 = acknowledgment en el validador). Vive en la rama de integración
  `archivo-redactor`; las ramas `review/arquitectura-2026-12-20-*` son el dossier por modelo.
- **Nada implementado**: ningún change de OpenSpec abierto; los PRs de implementación irán con base
  `archivo-redactor`, nunca a `main`.

## Notas relacionadas (vault privado)

- `10_Agent_Memory/Proyectos/tecolote-revision-arquitectura-2026-12-20.md` (fase 1)
- `10_Agent_Memory/Proyectos/tecolote-decisiones.md` (contexto del producto)
