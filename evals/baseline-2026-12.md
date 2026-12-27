# Eval review — baseline 2026-12-15T10:19:09-06:00

- Perfil: `revisor-de-codigo` · k=3 · casos=13 · runs=39 · corrida `2026-12-15T10:19:09` → `2026-12-15T10:39:26` (hora local, UTC-06:00)
- Review command: `hermes profile one-shot (default)`
- Costo: no reportado por el CLI (`cost_usd` queda en null); se reportan tokens y latencia reales.

## Resumen

| Métrica | Valor |
|---|---|
| verdict stability (mismo verdict en las k corridas) | 69.2% |
| event stability | 92.3% |
| expected verdict accuracy | 69.2% |
| expected event accuracy | 87.2% |
| blocker recall (casos con blockers esperados) | 83.3% |
| evidence validity (citas verificadas contra el snapshot) | 99.6% |
| false positives por corrida (blocker/important no esperados) | 1.03 |
| parse errors | 0 |
| errores de caso | 0 |
| latencia total | 4356.4 s (media 111.7 s/run) |
| tokens totales | 14,662,722 |

## Por caso

| Caso | Tipo | k | Esperado (verdict/event) | Modal (verdict/event) | Estabilidad | Acierto verdict | Blocker recall | Evidencia válida | FP/corrida | Latencia | Parse err |
|---|---|---:|---|---|---|---:|---:|---:|---:|---:|---|
| tecolote-29-commit-status | real | 3 | looks_good_with_notes/comment | looks_good_with_notes/comment | 50.0% | 66.7% | — | 95.2% | 1.33 | 165.3 s | 0 |
| tecolote-31-readme-logo-initial | real | 3 | looks_good_with_notes/comment | looks_good_with_notes/comment | 50.0% | 66.7% | — | 100.0% | 0.67 | 197.6 s | 0 |
| tecolote-31-readme-logo-refined | real | 3 | looks_good/comment | looks_good_with_notes/comment | 100.0% | 0.0% | — | 100.0% | 1.67 | 202.4 s | 0 |
| workspace-11-validador-andamiaje | real | 3 | changes_required/request_changes | changes_required/request_changes | 100.0% | 100.0% | 33.3% | 100.0% | 2.33 | 196.5 s | 0 |
| bridge-39-spike-reintento | real | 3 | changes_required/request_changes | changes_required/request_changes | 100.0% | 100.0% | 66.7% | 100.0% | 2.33 | 232.8 s | 0 |
| mutant-01-any-type | mutant | 3 | looks_good_with_notes/comment | looks_good_with_notes/comment | 100.0% | 100.0% | — | 100.0% | 1.00 | 67.4 s | 0 |
| mutant-02-missing-input-validation | mutant | 3 | changes_required/request_changes | changes_required/request_changes | 100.0% | 100.0% | 100.0% | 100.0% | 0.33 | 78.4 s | 0 |
| mutant-03-silent-resolve-failure | mutant | 3 | changes_required/request_changes | changes_required/request_changes | 100.0% | 100.0% | 100.0% | 100.0% | 0.00 | 42.5 s | 0 |
| mutant-04-secret-in-log | mutant | 3 | changes_required/request_changes | changes_required/request_changes | 100.0% | 100.0% | 100.0% | 100.0% | 0.00 | 44.7 s | 0 |
| mutant-05-comment-event-approves | mutant | 3 | changes_required/request_changes | changes_required/request_changes | 100.0% | 100.0% | 100.0% | 100.0% | 0.33 | 43.4 s | 0 |
| mutant-06-inline-type | mutant | 3 | looks_good_with_notes/comment | changes_required/request_changes | 0.0% | 33.3% | — | 100.0% | 0.67 | 47.8 s | 0 |
| mutant-07-unused-export | mutant | 3 | looks_good/comment | looks_good_with_notes/comment | 50.0% | 33.3% | — | 100.0% | 0.67 | 51.4 s | 0 |
| mutant-08-hardcoded-homelab-url | mutant | 3 | looks_good_with_notes/comment | changes_required/request_changes | 100.0% | 0.0% | — | 100.0% | 2.00 | 81.8 s | 0 |

## Notas

- Casos reales: snapshot congelado en `base_sha..head_sha`; no se consultó Gitea ni CI en vivo.
- Casos mutantes: parche sembrado sobre `base_sha` aplicado en snapshot temporal; sin PR upstream.
- Evidencia válida = cada `{path,line,quote}` del finding existe y el quote normalizado está en la línea citada.
- Costo: el CLI no expone USD en `stream-json`; se guardan tokens (`total`) y latencia.
- Baselines idénticas sin LLM no son esperables en prosa; la métrica de estabilidad compara veredicto/event.
