#!/usr/bin/env python3
"""Congela el corpus de historial del portfolio (example/portfolio) para el benchmark F6.

Recolecta todos los PRs del repo (abiertos, mergeados y cerrados), sus reviews de tecolote y de
humanos, los commits de cada PR y los metadatos de las propuestas locales del watch (verdict,
event, model_id, prompt_hash, protocol). El resultado (por defecto `~/.cache/tecolote/portfolio/corpus.json`) es un
snapshot de sólo lectura que los análisis y el benchmark consumen **sin red**.

No llama a ningún LLM ni publica nada. El token se lee de `GITEA_TOKEN` (o `--token-env`) y
nunca se escribe en la salida. **Privacidad**: el repo de la muestra es privado
(`example/portfolio`) y este repo es público. El corpus crudo se escribe FUERA del árbol del
repositorio (por defecto `~/.cache/tecolote/portfolio/corpus.json`); el script se niega a escribir
dentro de un checkout git (review 380 F-1). Sólo se publican agregados sanitizados
(`feedback.json`, reporte) sin rutas, títulos ni bodies.

Uso:
  GITEA_TOKEN=... GITEA_API_BASE=https://gitea.example.com/api/v1 python3 evals/extract_portfolio_corpus.py \
      --api-base "$GITEA_API_BASE" --repo <owner>/<repo> \
      --proposals-dir <dir de proposals/ del watch> \
      [--out ~/.cache/tecolote/portfolio/corpus.json]

`--repo` y `--proposals-dir` son obligatorios: el script no hornea repos ni rutas del operador
(review 385 F-3).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.request
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
PROPOSAL_GLOB = "{repo}__*.md"
SEAL_RE = re.compile(r"tecolote review: ([a-z_]+) — .*?commit ([0-9a-f]{7,40})")
# Bloque de finding: línea de encabezado + líneas de continuación indentadas.
BLOCK_RE = re.compile(
    r"^- \*\*(blocker|important|nit)\*\* `(F-\d+)` — `([^`]+)`\n((?:  .*\n)*)", re.M
)


def api_get(base: str, path: str, token: str) -> Any:
    req = urllib.request.Request(f"{base}{path}", headers={"Authorization": f"token {token}"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8", "strict"))


def api_get_all(base: str, path: str, token: str, separator: str = "?") -> list[dict[str, Any]]:
    """Recorre una lista paginada de Gitea (limit=50, page=N) hasta agotarla."""
    items: list[dict[str, Any]] = []
    page = 1
    while True:
        batch = api_get(base, f"{path}{separator}limit=50&page={page}", token)
        if not isinstance(batch, list) or not batch:
            break
        items.extend(batch)
        page += 1
        if len(batch) < 50:
            break
    return items


def fetch_prs(base: str, repo: str, token: str) -> list[dict[str, Any]]:
    return api_get_all(base, f"/repos/{repo}/pulls?state=all&sort=created&direction=asc", token, separator="&")


def parse_findings(body: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for m in BLOCK_RE.finditer(body or ""):
        severity, fid, loc, rest = m.group(1), m.group(2), m.group(3), m.group(4)
        text = " ".join(line.strip() for line in rest.splitlines()).strip()
        path, _, line = loc.rpartition(":")
        entry: dict[str, Any] = {
            "id": fid,
            "severity": severity,
            "path": path or loc,
            "loc": loc,
        }
        if line.isdigit():
            entry["line"] = int(line)
        if text:
            entry["summary"] = text[:600]
        out.append(entry)
    return out


def parse_proposal(path: Path) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    fm: dict[str, str] = {}
    if m:
        for line in m.group(1).splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                fm[k.strip()] = v.strip()
    return {
        "file": path.name,
        "sha": fm.get("sha"),
        "verdict": fm.get("verdict"),
        "event": fm.get("event"),
        "pack_hash": fm.get("pack_hash"),
        "prompt_hash": fm.get("prompt_hash"),
        "model_id": fm.get("model_id"),
        "protocol": fm.get("protocol"),
    }


def _inside_git_checkout(path: Path) -> bool:
    for parent in [path, *path.parents]:
        if (parent / ".git").exists():
            return True
    return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--api-base", default=os.environ.get("GITEA_API_BASE", ""))
    ap.add_argument("--repo", required=True, help="repositorio a congelar, p. ej. owner/repo")
    ap.add_argument("--token-env", default="GITEA_TOKEN")
    ap.add_argument(
        "--proposals-dir",
        required=True,
        help="directorio de proposals/ del watch local (se lee localmente; no se versiona)",
    )
    ap.add_argument("--out", default=str(Path.home() / ".cache" / "tecolote" / "portfolio" / "corpus.json"))
    args = ap.parse_args()

    token = os.environ.get(args.token_env, "").strip()
    if not token:
        print(f"error: missing {args.token_env}", file=sys.stderr)
        return 1
    if not args.api_base.strip():
        print("error: --api-base or GITEA_API_BASE is required (no baked-in URL)", file=sys.stderr)
        return 1
    out_path = Path(args.out).expanduser().resolve()
    if _inside_git_checkout(out_path):
        print(
            "error: refusing to write the private corpus inside a git checkout "
            f"({out_path}); use a path outside the repo such as ~/.cache/tecolote/portfolio/corpus.json",
            file=sys.stderr,
        )
        return 1

    proposals: dict[tuple[int, str], dict[str, Any]] = {}
    pdir = Path(os.path.expanduser(args.proposals_dir))
    owner_repo = args.repo.replace("/", "__")
    if pdir.is_dir():
        for f in sorted(pdir.glob(PROPOSAL_GLOB.format(repo=owner_repo))):
            meta = parse_proposal(f)
            m = re.match(r"^" + re.escape(owner_repo) + r"__(\d+)__[0-9a-f]+\.md$", f.name)
            if m and meta.get("sha"):
                proposals[(int(m.group(1)), meta["sha"][:10])] = meta

    prs = fetch_prs(args.api_base, args.repo, token)
    corpus: list[dict[str, Any]] = []
    for p in prs:
        n = int(p["number"])
        reviews: list[dict[str, Any]] = []
        for r in api_get_all(args.api_base, f"/repos/{args.repo}/pulls/{n}/reviews", token):
            full = r if (r.get("body") or "").strip() else api_get(
                args.api_base, f"/repos/{args.repo}/pulls/{n}/reviews/{r['id']}", token
            )
            body = full.get("body") or ""
            entry: dict[str, Any] = {
                "id": full["id"],
                "user": full["user"]["login"],
                "state": full["state"],
                "commit_id": full.get("commit_id"),
                "submitted_at": full.get("submitted_at"),
                "body": body,
            }
            if full["user"]["login"] == "tecolote-review":
                seal = SEAL_RE.search(body)
                entry["verdict"] = seal.group(1) if seal else None
                entry["findings"] = parse_findings(body)
                entry["published_commit"] = seal.group(2) if seal else None
                meta = proposals.get((n, (full.get("commit_id") or "")[:10]))
                if meta:
                    entry["proposal"] = {
                        k: meta[k] for k in ("verdict", "event", "pack_hash", "prompt_hash", "model_id", "protocol") if meta.get(k)
                    }
            reviews.append(entry)

        commits = [
            {
                "sha": c["sha"],
                "created": c.get("created"),
                "created_at": (c.get("commit") or {}).get("committer", {}).get("date"),
                "message": ((c.get("commit") or {}).get("message") or "").split("\n")[0],
            }
            for c in api_get_all(args.api_base, f"/repos/{args.repo}/pulls/{n}/commits", token)
        ]

        corpus.append(
            {
                "number": n,
                "title": p.get("title"),
                "state": p.get("state"),
                "merged": bool(p.get("merged")),
                "merged_at": p.get("merged_at"),
                "created_at": p.get("created_at"),
                "user": (p.get("user") or {}).get("login"),
                "base": (p.get("base") or {}).get("ref"),
                "base_sha": (p.get("base") or {}).get("sha"),
                "head_sha": (p.get("head") or {}).get("sha"),
                "changed_files": p.get("changed_files"),
                "additions": p.get("additions"),
                "deletions": p.get("deletions"),
                "commits": commits,
                "reviews": reviews,
            }
        )

    doc = {
        "schema_version": SCHEMA_VERSION,
        "generated_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "repo": args.repo,
        "note": "Snapshot offline del historial de PRs; no requiere red para analizarse. Sin LLM.",
        "prs": corpus,
    }
    out_path = Path(args.out).expanduser()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    teco = sum(1 for p in corpus for r in p["reviews"] if r["user"] == "tecolote-review" and r["state"] in ("COMMENT", "REQUEST_CHANGES"))
    print(f"wrote {out_path} — {len(corpus)} PRs, {sum(len(p['reviews']) for p in corpus)} reviews, {teco} de tecolote")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
