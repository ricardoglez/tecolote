# Comparativa de los dos modelos (fase 1 — 20-dic-2026)

> Mismo brief, mismo agente read-only, mismo worktree (`main 236792e`). Reportes completos en `fase1/`.

## Comparativa de los dos modelos (mismo brief, mismo agente, mismo worktree)

| | glm-5.3 | kimi-k3.1-pro |
|---|---|---|
| Tiempo | **5 min 51 s** (20:23:57→20:29:48) | 13 min 03 s (20:23:58→20:37:01) |
| Pasos / tool calls | 49 / 96 | 20 / 123 |
| Reporte | 31.4k chars, 220 líneas | 29.7k chars, 307 líneas |
| Tokens in / cache read / out / rsn | 149,694 / 4,405,888 / 12,519 / 16,172 | 285,184 / 2,768,640 / 16,924 / 21,502 |
| Costo estimado (con reasoning como output) | **~$1.48** | **~$1.51** |
| Allowance Go consumido | ~0.74% (cap $200) | ~2.5% (cap $60) |
| Allowance medido antes/después | 69% → 72% (+3 pts entre las dos) | ídem |
| Herramientas usadas | read, glob, grep, execute (sandbox) | read, glob, grep, execute (sandbox) |
| Errores / ediciones | 0 / 0 | 0 / 0 |
| Hallazgos | 12 (2 altas, 5 medias, 4 bajas, 1 info) | 12 (4 altas, 7 medias, 1 baja) |
| Inventados en muestra de 7 (3 glm, 4 kimi) | 0 | 0 |

### Pros y contras

**glm-5.3**
- **Pro**: el más rápido y barato en allowance (0.74% vs 2.5%); estructura impecable y fiel al brief
  (cada dimensión contestada en su lugar); fuerte en **contratos y rutas de error** — encontró lo que
  kimi no vio: `A-5` (throws fuera del try y handler sin catch → se saltan `ok/asToolError`), `A-6`
  (N+1 sin paginar en `list_review_comments`), `A-8` (doble registro de tools), `A-9` (cursor decodificado
  dos veces), `A-11` (campos muertos del pack). Corrigió **un error del brief** (el CLI no tiene subcomandos
  `review`/`watch`). Marca hecho vs hipótesis con disciplina.
- **Contra**: menos profundo en el diagnóstico de fondo (no vio que la cadena `ReviewPack → Review` no
  cierra por falta de materia prima, ni que la gate ignora CI/specs/cobertura, ni el retry sobre mutaciones,
  ni la confusión `review_id`/`comment_id`). Varias propuestas son higiene.

**kimi-k3.1-pro**
- **Pro**: **más profundo arquitectónicamente**; severidades mejor calibradas (4 altas); hallazgos que
  glm no vio: `A-2` (el pack no trae contenido/hash de archivos y el worktree se borra → un cliente "sólo
  pack" no puede generar evidencia; `expectedPackHash` no se pasa en la ruta normal; el eval lo compara
  contra sí mismo — tautológico; sin fingerprint de diagnóstico para findings tool-backed), `A-3` (la gate
  sólo ve findings del LLM: CI fallido/pending, openspec no validado, truncado → `looks_good`), `A-5`
  (`inline_comment`/`inline_suggestion` devuelven el **review id** como comment id), `A-6` (retry genérico
  sobre POST → mutaciones duplicadas), `A-8` (JSON inválido de analyzer → "cero diagnósticos" con
  cobertura `ran`), `A-10` (specs contradictorios entre sí; `docs/evals.xml` aún dice 9 tools), `A-11`
  (MCP y CLI duplican orquestación y divergen en token/baseUrl), `A-12` (hotspots + tipos inline contra
  la regla del repo). Leyó el design archivado y respetó decisiones deliberadas (compatibilidad de
  `submit_review.approve`).
- **Contra**: 2.2× más lento; 2.2% del allowance vs 0.74%; se le fueron los contratos de error y la
  paginación; un poco más verboso.

**Veredicto**: no es "uno mejor que el otro" — son **complementarios**. kimi da el diagnóstico de fondo
(qué garantías del sistema no existen), glm da la capa de contratos/higiene. La unión es el entregable;
no hace falta escalar a otro modelo. Para una próxima pasada de arquitectura: kimi-k3.1-pro como
principal; glm-5.3 como segunda lectura barata.
