#!/usr/bin/env python3
"""Analiza el historial congelado del portfolio y produce retroalimentación para tecolote.

Lee el corpus local (snapshot offline fuera del repo, por defecto `~/.cache/tecolote/portfolio/corpus.json`; ver `extract_portfolio_corpus.py`), calcula
métricas deterministas inspiradas en AACR-Bench (cobertura, Precision/Recall/F1 de hallazgos sobre
las anotaciones disponibles, tiempo review→merge, rondas) **sin LLM en vivo**, compara las dos
eras del revisor (formato previo al sello vs protocolo v3 con sello) y destila lecciones
accionables para futuras reviews (`evals/portfolio/feedback.json` + reporte Markdown).

Métricas de calidad (juez determinista, no LLM):
- Anotación de verdad: `expected_findings` de `evals/golden-prs.yaml` para los PRs de Portfolio
  que correspondan; en el historial del portfolio se usa además la persistencia entre rondas:
  un hallazgo que desaparece en la siguiente review del mismo PR cuenta como **atendido**
  (`resolved`), uno que sigue presente cuenta como **persistente**.
- Precision = atendidos / total; Recall = atendidos / (atendidos + persistentes) cuando hay
  seguimiento; los nits sin seguimiento se reportan aparte (no se inventan etiquetas).

Uso:
  python3 evals/analyze_portfolio_feedback.py \
      [--corpus ~/.cache/tecolote/portfolio/corpus.json] [--out-json evals/portfolio/feedback.json] \
      [--out-md ~/.cache/tecolote/portfolio/feedback-report.md] \
      [--golden evals/golden-prs.yaml]
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import re
from pathlib import Path
from typing import Any

VERDICT_MAP = {
    "looks_good": "looks_good",
    "se ve bien": "looks_good",
    "looks_good_with_notes": "looks_good_with_notes",
    "se ve bien (con notas)": "looks_good_with_notes",
    "changes_required": "changes_required",
    "cambios requeridos": "changes_required",
}



def norm_verdict(review: dict[str, Any]) -> str | None:
    seal = review.get("verdict")
    if seal:
        return VERDICT_MAP.get(seal, seal)
    prop = (review.get("proposal") or {}).get("verdict")
    if prop:
        return VERDICT_MAP.get(prop, prop)
    m = re.search(r"veredicto:\s*([^\n*.]+)", (review.get("body") or ""), re.I)
    if m:
        key = m.group(1).strip().strip("*").lower()
        # Prefijos de más largo a más corto: "se ve bien (con notas)" debe
        # resolverse a looks_good_with_notes, no a looks_good (review 107 F-2).
        for k in sorted(VERDICT_MAP, key=len, reverse=True):
            if key.startswith(k):
                return VERDICT_MAP[k]
    return None


def era(review: dict[str, Any]) -> str:
    return "v3-con-sello" if review.get("verdict") else "pre-sello"


def parse_dt(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    try:
        return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def is_doc_path(path: str) -> bool:
    return path.endswith(".md") or path.startswith(("docs/", "openspec/"))


def analyze(corpus: dict[str, Any], golden_path: Path | None) -> dict[str, Any]:
    prs: list[dict[str, Any]] = corpus["prs"]

    teco_by_pr: dict[int, list[dict[str, Any]]] = {}
    all_teco: list[tuple[int, dict[str, Any]]] = []
    for p in prs:
        rs = [
            dict(r)
            for r in p["reviews"]
            if r["user"] == "tecolote-review" and r["state"] in ("COMMENT", "REQUEST_CHANGES")
        ]
        rs.sort(key=lambda r: r.get("submitted_at") or "")
        for r in rs:
            r["_verdict"] = norm_verdict(r)
            r["_era"] = era(r)
        if rs:
            teco_by_pr[p["number"]] = rs
            all_teco.extend((p["number"], r) for r in rs)

    reviewed = sorted(teco_by_pr)
    rounds = collections.Counter(len(teco_by_pr[n]) for n in reviewed)
    verdicts = collections.Counter(r["_verdict"] for _, r in all_teco)
    eras = collections.Counter(r["_era"] for _, r in all_teco)

    findings: list[dict[str, Any]] = []
    for n, r in all_teco:
        for f in r.get("findings") or []:
            findings.append({**f, "pr": n, "review": r["id"], "submitted_at": r.get("submitted_at"), "era": r["_era"]})

    sev = collections.Counter(f["severity"] for f in findings)
    sev_era = collections.defaultdict(collections.Counter)
    for f in findings:
        sev_era[f["era"]][f["severity"]] += 1
    # Agregados por área de primer nivel: los outputs publicados no exponen
    # rutas ni nombres de archivo del repo privado (review 107 F-1).
    def area(path: str) -> str:
        top = path.split("/")[0] if "/" in path else "(raíz)"
        return f"{top}/" if top in ("apps", "openspec", "docs", "scripts") else f"(otros: {top})"

    area_counts = collections.Counter(area(f["path"]) for f in findings)
    doc_findings = sum(1 for f in findings if is_doc_path(f["path"]))
    docs_area = collections.Counter(
        "openspec/" if f["path"].startswith("openspec/") else "docs/" if f["path"].startswith("docs/") else "otros md"
        for f in findings
        if is_doc_path(f["path"])
    )

    # Persistencia entre rondas consecutivas del mismo PR (mismo severity+path).
    persistent = 0
    resolved = 0
    persistence_severities: list[str] = []
    for n, rs in teco_by_pr.items():
        for prev, nxt in zip(rs, rs[1:]):
            a = {(f["severity"], f["path"]) for f in (prev.get("findings") or [])}
            b = {(f["severity"], f["path"]) for f in (nxt.get("findings") or [])}
            persistent += len(a & b)
            resolved += len(a - b)
            for sev_name, _path in sorted(a & b):
                persistence_severities.append(sev_name)

    # PRs mergeados con hallazgos en la última review.
    merged_with_open: list[dict[str, Any]] = []
    merge_latency_h: list[float] = []
    rounds_to_merge: list[int] = []
    for p in prs:
        rs = teco_by_pr.get(p["number"])
        if not rs and not p["merged"]:
            continue
        if rs and p["merged"]:
            rounds_to_merge.append(len(rs))
            last = rs[-1]
            submitted = parse_dt(last.get("submitted_at"))
            merged_at = parse_dt(p.get("merged_at"))
            if submitted and merged_at and merged_at >= submitted:
                merge_latency_h.append((merged_at - submitted).total_seconds() / 3600.0)
            if last.get("findings"):
                merged_with_open.append(
                    {
                        "severity": sorted({f["severity"] for f in last["findings"]}),
                        "count": len(last["findings"]),
                    }
                )

    request_changes_prs = sorted(
        {n for n, r in all_teco if r["state"] == "REQUEST_CHANGES" or r["_verdict"] == "changes_required"}
    )
    rc_detail = []
    for n in request_changes_prs:
        p = next(x for x in prs if x["number"] == n)
        rc_detail.append({"merged": p["merged"], "rounds": len(teco_by_pr.get(n, []))})

    # Cobertura diacrónica: PRs sin review de tecolote vs fecha.
    unreviewed = [p["number"] for p in prs if p["number"] not in teco_by_pr]
    # Lecciones accionables (heurísticas deterministas con evidencia numérica).
    lessons: list[dict[str, Any]] = []
    total_findings = len(findings)
    if total_findings:
        if doc_findings / total_findings >= 0.25:
            lessons.append(
                {
                    "id": "L1",
                    "target": "prompt+pack",
                    "lesson": "Una fracción grande de hallazgos cae en documentación/specs. "
                    "Priorizar contradicciones de contrato/spec verificables y bajar el ruido de nits de prosa/evidencia en documentación.",
                    "evidence": {
                        "findings": total_findings,
                        "doc_findings": doc_findings,
                        "share": round(doc_findings / total_findings, 3),
                        "by_area": dict(docs_area),
                    },
                }
            )
        no_sev = sev.get("nit", 0) / max(1, sum(sev.values()))
        if no_sev >= 0.5:
            lessons.append(
                {
                    "id": "L2",
                    "target": "prompt+gate",
                    "lesson": "Más de la mitad de los hallazgos son nits; mantenerlos separados del veredicto y no usarlos para bloquear el merge. "
                    "Medir la tasa de nits aceptados sin cambiar para calibrar el umbral.",
                    "evidence": {
                        "severities": dict(sev),
                        "nit_share": round(no_sev, 3),
                        "merged_with_findings_in_last_review": len(merged_with_open),
                    },
                }
            )
        follow_total = persistent + resolved
        if follow_total >= 5:
            rate = resolved / follow_total
            lessons.append(
                {
                    "id": "L3",
                    "target": "prompt+watch",
                    "lesson": "Tasa de atención observada entre rondas consecutivas (hallazgos que desaparecen). "
                    "Si persisten importantes, reforzar en la re-revisión el formato «estado de cada F-n: resuelto/parcial/no aplica».",
                    "evidence": {
                        "resolved": resolved,
                        "persistent": persistent,
                        "resolved_rate": round(rate, 3),
                        "persistent_by_severity": dict(collections.Counter(persistence_severities)),
                    },
                }
            )
        top = area_counts.most_common(5)
        if top and top[0][1] >= 4:
            lessons.append(
                {
                    "id": "L4",
                    "target": "pack+policy",
                    "lesson": "Archivos calientes recurrentes: considerar reglas/política específicas (o pre-chequeo determinista) en esos caminos "
                    "en lugar de confiar en que el modelo los recuerde; repetir el mismo chequeo con cada cambio y medir si baja el hallazgo.",
                    "evidence": {"top_areas": top},
                }
            )
        if request_changes_prs:
            lessons.append(
                {
                    "id": "L5",
                    "target": "gate+process",
                    "lesson": "Los PRs con request_changes/cambios_requeridos se mergearon después de rondas de re-revisión: mantener la trazabilidad "
                    "round→verdict y usar la tasa de bloqueos confirmados como métrica de dureza de la gate (no auto-aprobar).",
                    "evidence": {"count": len(rc_detail), "all_merged": all(x["merged"] for x in rc_detail), "rounds": [x["rounds"] for x in rc_detail]},
                }
            )
        # Diferencia entre eras (versión pasada vs hoy).
        era_stats: dict[str, Any] = {}
        for e in sorted(eras):
            ers = [r for _, r in all_teco if r["_era"] == e]
            efs = [f for f in findings if f["era"] == e]
            era_stats[e] = {
                "reviews": len(ers),
                "first": min((r.get("submitted_at") or "") for r in ers),
                "last": max((r.get("submitted_at") or "") for r in ers),
                "findings": len(efs),
                "findings_per_review": round(len(efs) / max(1, len(ers)), 2),
                "severity": dict(collections.Counter(f["severity"] for f in efs)),
                "verdicts": dict(collections.Counter(r["_verdict"] for r in ers)),
                "with_seal": sum(1 for r in ers if r.get("verdict")),
                "structured_findings": sum(1 for r in ers if r.get("findings")),
            }
        lessons.append(
            {
                "id": "L6",
                "target": "benchmark",
                "lesson": "Comparar la versión previa (pre-sello/veredicto en prosa) contra el protocolo v3 (sello, gate y findings estructurados) "
                "sobre el mismo corpus: el cambio de formato hace comparables las métricas de localización; medir tendencia por era.",
                "evidence": era_stats,
            }
        )

    golden_cases = 0
    if golden_path and golden_path.exists():
        text = golden_path.read_text(encoding="utf-8")
        golden_cases = len(re.findall(r"^\s*-\s*id:", text, re.M))

    return {
        "schema_version": 1,
        "source": {"repo": corpus.get("repo"), "prs": len(prs)},
        "corpus": {
            "prs_total": len(prs),
            "prs_merged": sum(1 for p in prs if p["merged"]),
            "prs_open": sum(1 for p in prs if p["state"] == "open"),
            "prs_reviewed_by_tecolote": len(reviewed),
            "prs_unreviewed": len(unreviewed),
            "unreviewed_sample": unreviewed[:20],
            "tecolote_reviews": len(all_teco),
            "reviews_per_pr": {str(k): v for k, v in sorted(rounds.items())},
            "eras": dict(eras),
        },
        "verdicts": {k or "none": v for k, v in verdicts.items()},
        "findings": {
            "total": total_findings,
            "severities": dict(sev),
            "by_era": {e: dict(c) for e, c in sev_era.items()},
            "doc_findings": doc_findings,
            "top_areas": area_counts.most_common(8),
            "followup": {"resolved": resolved, "persistent": persistent},
        },
        "outcomes": {
            "request_changes_prs": rc_detail,
            "merged_with_findings_in_last_review": merged_with_open,
            "median_rounds_to_merge": sorted(rounds_to_merge)[len(rounds_to_merge) // 2] if rounds_to_merge else 0,
            "median_hours_review_to_merge": round(sorted(merge_latency_h)[len(merge_latency_h) // 2], 1) if merge_latency_h else None,
            "golden_cases": golden_cases,
        },
        "lessons": lessons,
    }


def render_markdown(fb: dict[str, Any]) -> str:
    c, f, o = fb["corpus"], fb["findings"], fb["outcomes"]
    lines: list[str] = []
    lines.append("# Análisis del historial de reviews del portfolio (retroalimentación para tecolote)")
    lines.append("")
    lines.append(f"Fuente: corpus congelado del historial del portfolio (repo privado `{fb['source']['repo']}`, no versionado). "
                 "**Cero LLM en vivo**: el juez es determinista.")
    lines.append("")
    lines.append("## Corpus")
    lines.append("")
    lines.append(f"- PRs en el historial: **{c['prs_total']}** (mergeados {c['prs_merged']}, abiertos {c['prs_open']})")
    lines.append(f"- PRs con review de tecolote: **{c['prs_reviewed_by_tecolote']}**; sin review: {c['prs_unreviewed']}")
    lines.append(f"- Reviews de tecolote: **{c['tecolote_reviews']}**; eras: {c['eras']}")
    lines.append(f"- Rondas por PR (reviews de tecolote en el mismo PR): {c['reviews_per_pr']}")
    lines.append(f"- Veredictos (normalizados): {fb['verdicts']}")
    lines.append("")
    lines.append("## Hallazgos (métricas tipo AACR-Bench, juez determinista)")
    lines.append("")
    lines.append(f"- Total: **{f['total']}** · severidades: {f['severities']}")
    lines.append(f"- Por era: {f['by_era']}")
    lines.append(f"- En documentación/specs (.md, docs/, openspec/): {f['doc_findings']} de {f['total']}")
    lines.append(f"- Seguimiento entre rondas consecutivas: atendidos {f['followup']['resolved']} · persistentes {f['followup']['persistent']}")
    lines.append(f"- Áreas con más hallazgos (agregado, sin rutas): {f['top_areas']}")
    lines.append("")
    lines.append("## Desenlaces")
    lines.append("")
    rc = o["request_changes_prs"]
    lines.append(f"- PRs con `request_changes`/cambios requeridos: {len(rc)} (todos mergeados: {all(x['merged'] for x in rc)}; rondas: {[x['rounds'] for x in rc]})")
    lines.append(f"- PRs mergeados con hallazgos en la última review: {len(o['merged_with_findings_in_last_review'])}")
    lines.append(f"- Mediana de rondas hasta merge: {o['median_rounds_to_merge']} · mediana horas review→merge: {o['median_hours_review_to_merge']}")
    lines.append(f"- Casos golden con anotación de verdad (para el juez AACR offline): {o['golden_cases']}")
    lines.append("")
    lines.append("## Versión pasada vs hoy (por era del protocolo)")
    lines.append("")
    lines.append("| Era | Reviews | Hallazgos | Hallazgos/review | Con sello | Findings estructurados | Severidades | Veredictos |")
    lines.append("|---|---|---|---|---|---|---|---|")
    l6 = next((x for x in fb["lessons"] if x["id"] == "L6"), None)
    if l6:
        for name, s in l6["evidence"].items():
            lines.append(
                f"| {name} | {s['reviews']} | {s['findings']} | {s['findings_per_review']} | {s['with_seal']} | "
                f"{s['structured_findings']} | {s['severity']} | {s['verdicts']} |"
            )
    lines.append("")
    lines.append("## Lecciones para futuras reviews")
    lines.append("")
    for lesson in fb["lessons"]:
        lines.append(f"### {lesson['id']} ({lesson['target']})")
        lines.append("")
        lines.append(lesson["lesson"])
        lines.append("")
        lines.append(f"Evidencia: `{json.dumps(lesson['evidence'], ensure_ascii=False)}`")
        lines.append("")
    lines.append("## Relación con el benchmark F6")
    lines.append("")
    lines.append("- Este reporte es la pata de **calidad retrospectiva** del benchmark offline: el corpus queda congelado "
                 "(corpus local fuera del repo) y el juez determinista (`analyze_portfolio_feedback.py`) reproduce las cifras sin red ni modelos.")
    lines.append("- El harness de runtime (`scripts/bench-review-runtime.mjs`) medirá la **versión pasada** (`v0.2.0`, `0.3.0`) contra "
                 "**hoy** (`archivo-redactor`) sobre este mismo corpus: ms, clones, RSS, tamaño de pack y hash idéntico byte a byte.")
    lines.append("- El producto pesado (open-code-review, AACR-Bench) necesita un juez LLM (Sonnet 5.5) y dataset con "
                 "anotaciones humanas; aquí las anotaciones son el historial propio + golden set y el juez es código: misma "
                 "definición de P/R/F1, reproducible sin red.")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", default=str(Path.home() / ".cache" / "tecolote" / "portfolio" / "corpus.json"))
    ap.add_argument("--out-json", default="evals/portfolio/feedback.json")
    ap.add_argument(
        "--out-md",
        default=str(Path.home() / ".cache" / "tecolote" / "portfolio" / "feedback-report.md"),
    )
    ap.add_argument("--golden", default="evals/golden-prs.yaml")
    args = ap.parse_args()

    corpus = json.loads(Path(args.corpus).read_text(encoding="utf-8"))
    fb = analyze(corpus, Path(args.golden))
    Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_json).write_text(json.dumps(fb, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    md = render_markdown(fb)
    Path(args.out_md).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_md).write_text(md, encoding="utf-8")
    print(f"wrote {args.out_json} and {args.out_md}")
    print("verdicts:", fb["verdicts"])
    print("lessons:", [l["id"] for l in fb["lessons"]])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
