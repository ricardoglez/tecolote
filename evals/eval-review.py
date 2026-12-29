#!/usr/bin/env python3
"""Run tecolote review evals (F0) over the golden case set.

Reads `evals/golden-prs.yaml`, materializes each case in an isolated temporary snapshot
(real cases check out the pinned head; mutant cases apply a seeded patch on the base),
invokes the reviewer headless K times without publishing anything, parses its JSON review,
and reports stability / recall / false-positive / evidence metrics.

The reviewer is selected with `--profile` (a Hermes profile) or `--reviewer-cmd` (a
command with `{prompt_file}`-style placeholders); when neither is passed the harness uses
`defaults.reviewer_profile` from the YAML (default `revisor-de-codigo`, which must exist in the
local Hermes install). For tests or dry runs, pass
`--reviewer-cmd 'python3 /path/to/stub.py {prompt_file} ...'`.

Limitaciones conocidas:
- Por defecto asume un entorno local (`hermes`, `--repo-root` por omisión `~/repos` o
  `EVAL_REPO_ROOT`, y el perfil `revisor-de-codigo`); la identidad local de cada caso sale de
  `local_repo`, con fallback al último segmento (`basename`) de `repo`. Usar `--repo-root`,
  `--profile`, `--reviewer-cmd` o las variables `EVAL_*` para otro entorno. Los casos y las
  métricas no dependen de Gitea en vivo.
- Las k corridas de un caso comparten el mismo snapshot local; el prompt prohíbe escribir, pero
  un reviewer que escriba podría contaminar las corridas siguientes. Separar un snapshot por
  corrida queda pendiente para cuando K>1 se use como juicio (F1/F2).
- `EVAL_GIT_TOKEN` sólo se usa si hay que clonar un repo ausente de `--repo-root`/caché; los
  errores y stderr se redactan antes de guardarse o imprimirse.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shlex
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from string import Template
from typing import Any

try:
    import yaml
except ImportError:  # pragma: no cover
    print("error: missing PyYAML (python3 -m pip install pyyaml)", file=sys.stderr)
    raise

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_CASES = SCRIPT_DIR / "golden-prs.yaml"
DEFAULT_PROMPT = SCRIPT_DIR / "review_prompt.md"
SEVERITIES = ("blocker", "important", "nit")
VERDICTS = ("changes_required", "looks_good_with_notes", "looks_good")
EVENTS = ("request_changes", "comment")


def load_cases(path: Path) -> dict[str, Any]:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or "cases" not in data:
        raise ValueError(f"{path}: expected a mapping with a 'cases' list")
    return data


def local_repo_name(case: dict[str, Any]) -> str:
    """Directorio local del clon del caso: `local_repo` si existe; si no, el basename de `repo`."""
    return str(case.get("local_repo") or case["repo"].rsplit("/", 1)[-1])


def redact_secrets(text: str) -> str:
    """Oculta EVAL_GIT_TOKEN y userinfo de URLs antes de guardar/imprimir texto."""
    if not text:
        return text
    out = str(text)
    token = os.environ.get("EVAL_GIT_TOKEN", "")
    if token:
        from urllib.parse import quote, unquote

        variants = {token, quote(token, safe=""), unquote(token)}
        for value in sorted(variants, key=len, reverse=True):
            if value:
                out = out.replace(value, "***")
    # scheme://user[:pass]@host -> scheme://***@host
    out = re.sub(r"(?i)([a-z][a-z0-9+.-]*://)[^/\s@]+@", r"\1***@", out)
    return out


def run_git(args: list[str], cwd: Path | None = None, check: bool = True) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd) if cwd else None,
        capture_output=True,
        text=True,
    )
    if check and proc.returncode != 0:
        cmd = redact_secrets(" ".join(args))
        err = redact_secrets(proc.stderr.strip()[:500])
        raise RuntimeError(f"git {cmd} failed: {err}")
    return proc.stdout


def find_repo(repo_full: str, repo_root: Path, cache_dir: Path, remote_base: str | None,
              local_name: str | None = None) -> Path:
    repo_name = local_name or repo_full.rsplit("/", 1)[-1]
    for cand in (repo_root / repo_name, repo_root / "gitea" / repo_name):
        if (cand / ".git").exists():
            return cand
    cached = cache_dir / repo_name
    if (cached / ".git").exists():
        return cached
    if not remote_base:
        local_part = ""
        if local_name and local_name != repo_full.rsplit("/", 1)[-1]:
            local_part = f" (local {local_name})"
        raise FileNotFoundError(
            f"repo {repo_full}{local_part} not found under {repo_root} or {cache_dir}; "
            "pass --repo-root or --remote-base (or set EVAL_GIT_REMOTE_BASE)"
        )
    cache_dir.mkdir(parents=True, exist_ok=True)
    url = f"{remote_base.rstrip('/')}/{repo_full}.git"
    token = os.environ.get("EVAL_GIT_TOKEN", "")
    if token:
        scheme, rest = url.split("://", 1)
        from urllib.parse import quote

        url = f"{scheme}://x-access-token:{quote(token, safe='')}@{rest}"
    run_git(["clone", "-q", "--no-checkout", url, str(cached)])
    return cached


def materialize_case(case: dict[str, Any], args: argparse.Namespace, repo_root: Path,
                     cache_dir: Path, scratch_root: Path) -> tuple[Path, Path, Path, str]:
    """Return (case_dir, snapshot_dir, diff_file, actual_head_sha). Caller cleans case_dir on success."""
    repo_dir = find_repo(case["repo"], repo_root, cache_dir, args.remote_base, local_repo_name(case))
    case_dir = Path(tempfile.mkdtemp(prefix=f"eval-{case['id']}-", dir=str(scratch_root)))
    snapshot = case_dir / "repo"
    base_sha = case["base_sha"]
    try:
        try:
            run_git(["cat-file", "-e", f"{base_sha}^{{commit}}"], cwd=repo_dir)
        except RuntimeError as exc:
            raise RuntimeError(f"base_sha {base_sha} not found in {repo_dir}: {exc}") from exc

        run_git(["clone", "-q", "--shared", "--no-checkout", str(repo_dir), str(snapshot)])
        kind = case.get("kind", "real")
        if kind == "real":
            head_sha = case["head_sha"]
            try:
                run_git(["cat-file", "-e", f"{head_sha}^{{commit}}"], cwd=repo_dir)
            except RuntimeError as exc:
                raise RuntimeError(f"head_sha {head_sha} not found in {repo_dir}: {exc}") from exc
            run_git(["checkout", "-q", "--detach", head_sha], cwd=snapshot)
            diff = run_git(["diff", "--no-color", base_sha, head_sha], cwd=snapshot)
            actual_head = head_sha
        elif kind == "mutant":
            patch_rel = case.get("mutant_patch")
            if not patch_rel:
                raise ValueError(f"mutant case {case['id']} lacks mutant_patch")
            patch_path = (REPO_ROOT / patch_rel).resolve()
            if not patch_path.is_file():
                raise FileNotFoundError(f"mutant patch not found: {patch_path}")
            run_git(["checkout", "-q", "--detach", base_sha], cwd=snapshot)
            proc = subprocess.run(
                ["git", "apply", "--whitespace=nowarn", str(patch_path)],
                cwd=str(snapshot), capture_output=True, text=True,
            )
            if proc.returncode != 0:
                err = redact_secrets(proc.stderr.strip()[:500])
                raise RuntimeError(f"git apply failed for {case['id']}: {err}")
            # Para v3 el mutante necesita un head real en git (ReviewPack + evidencia
            # se verifican contra un commit): se commitea el parche en el snapshot temporal.
            run_git(["add", "-A"], cwd=snapshot)
            run_git([
                "-c", "user.name=Eval", "-c", "user.email=eval@example.test",
                "commit", "-q", "-m", f"eval mutant {case['id']}",
            ], cwd=snapshot)
            actual_head = run_git(["rev-parse", "HEAD"], cwd=snapshot).strip()
            diff = run_git(["diff", "--no-color", base_sha, actual_head], cwd=snapshot)
        else:
            raise ValueError(f"unknown case kind {kind!r} in {case['id']}")
        diff_file = case_dir / "diff.patch"
        diff_file.write_text(diff, encoding="utf-8")
        return case_dir, snapshot, diff_file, actual_head
    except Exception:
        shutil.rmtree(case_dir, ignore_errors=True)
        raise


def render_prompt(template_path: Path, case: dict[str, Any], snapshot: Path,
                  diff_file: Path, prompt_file: Path, pack_file: Path | None = None,
                  pack_hash: str = "", head_sha: str = "") -> None:
    template = Template(template_path.read_text(encoding="utf-8"))
    values = {
        "case_id": case["id"],
        "kind": case.get("kind", "real"),
        "repo": case["repo"],
        "snapshot_dir": str(snapshot),
        "diff_file": str(diff_file),
        "pack_file": str(pack_file) if pack_file else "not_applicable",
        "pack_hash": pack_hash or "not_applicable",
        "eval_tools_file": str(SCRIPT_DIR / "eval_tools.mjs"),
        "base_sha": case["base_sha"],
        "head_sha": head_sha or case.get("head_sha") or "not_applicable",
        "author": case.get("author", "unknown"),
    }
    prompt_file.write_text(template.safe_substitute(values), encoding="utf-8")


def build_reviewer_cmd(args: argparse.Namespace, profile: str, prompt_file: Path,
                       case: dict[str, Any], snapshot: Path, diff_file: Path) -> list[str]:
    if args.reviewer_cmd:
        mapping = {
            "prompt_file": str(prompt_file),
            "snapshot_dir": str(snapshot),
            "diff_file": str(diff_file),
            "case_id": case["id"],
            "repo": case["repo"],
        }
        parts = shlex.split(args.reviewer_cmd)
        return [p.format(**mapping) for p in parts]
    return [
        "hermes", "-p", profile, "chat",
        "--query-file", str(prompt_file),
        "--oneshot", "--format", "stream-json", "-Q",
        "-s", "architecture-review", "-s", "tecolote-watch",
        "--max-turns", str(args.max_turns),
    ]


def parse_stream_output(stdout: str) -> tuple[str, dict[str, Any], int | None, int | None]:
    """Extract (final_text, tokens, duration_ms, exit_code) from stream-json or plain stdout."""
    result_text = None
    fallback_texts: list[str] = []
    tokens: dict[str, Any] = {}
    duration_ms = None
    exit_code = None
    saw_json = False
    saw_typed = False
    for line in stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            evt = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(evt, dict):
            continue
        saw_json = True
        if isinstance(evt.get("type"), str):
            saw_typed = True
        if evt.get("type") == "result":
            result_text = evt.get("text") or result_text
            tokens = evt.get("tokens") or tokens
            duration_ms = evt.get("duration_ms", duration_ms)
            exit_code = evt.get("exit_code", exit_code)
        elif evt.get("type") == "text" and isinstance(evt.get("text"), str):
            fallback_texts.append(evt["text"])
    if not saw_json:
        return stdout, {}, None, None
    if not saw_typed and not fallback_texts:
        # Un reviewer de prueba puede imprimir el JSON del review directo (sin stream-json).
        return stdout, tokens, duration_ms, exit_code
    if result_text is None:
        result_text = fallback_texts[-1] if fallback_texts else ""
    return result_text, tokens, duration_ms, exit_code


def extract_json_object(text: str) -> dict[str, Any] | None:
    text = text.strip()
    if not text:
        return None
    candidates: list[str] = []
    # Fenced blocks first (prefer the last one).
    for match in re.finditer(r"```(?:json)?\s*(.*?)```", text, re.S | re.I):
        candidates.append(match.group(1).strip())
    candidates.append(text)
    # Last resort: scan every '{{' from right to left with raw_decode.
    for candidate in reversed(candidates):
        try:
            obj = json.loads(candidate)
            if isinstance(obj, dict) and "findings" in obj:
                return obj
        except json.JSONDecodeError:
            pass
    decoder = json.JSONDecoder()
    for idx in [m.start() for m in re.finditer(r"\{", text)][::-1]:
        try:
            obj, _ = decoder.raw_decode(text[idx:])
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "findings" in obj and "verdict" in obj:
            return obj
    return None


def norm_verdict(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    s = value.strip().lower().replace(" ", "_")
    if "changes_required" in s or "cambios_requeridos" in s:
        return "changes_required"
    if "looks_good_with_notes" in s or "con_notas" in s:
        return "looks_good_with_notes"
    if "looks_good" in s or "se_ve_bien" in s:
        return "looks_good"
    return None


def norm_event(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    s = value.strip().lower()
    if s in ("request_changes", "request-changes", "request changes", "cambios requeridos", "requestchanges"):
        return "request_changes"
    if s in ("comment", "comentario", "comment_only"):
        return "comment"
    if s in ("approve", "approved", "aprueba"):
        return "approve"
    return None


def norm_severity(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    s = value.strip().lower()
    if s in ("blocker", "bloqueante", "block", "critical", "cambios requeridos"):
        return "blocker"
    if s in ("important", "importante", "major", "warning"):
        return "important"
    if s in ("nit", "menor", "minor", "blue"):
        return "nit"
    return None


def to_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        m = re.search(r"\d+", value)
        if m:
            return int(m.group(0))
    return None


def norm_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def normalize_review(raw: dict[str, Any]) -> dict[str, Any]:
    verdict_raw = raw.get("verdict")
    verdict_obj = verdict_raw if isinstance(verdict_raw, dict) else {}
    raw_event = raw.get("event") or verdict_obj.get("event")
    findings = []
    raw_findings = raw.get("findings")
    if isinstance(raw_findings, list):
        for item in raw_findings:
            if not isinstance(item, dict):
                continue
            ev_raw = item.get("evidence")
            if isinstance(ev_raw, dict):
                ev_raw = [ev_raw]
            evidence = []
            if isinstance(ev_raw, list):
                for ev in ev_raw:
                    if not isinstance(ev, dict):
                        continue
                    evidence.append({
                        "path": str(ev.get("path") or item.get("path") or "").strip().lstrip("./"),
                        "line": to_int(ev.get("line") if ev.get("line") is not None else ev.get("start_line")),
                        "end_line": to_int(ev.get("end_line")),
                        "quote": str(ev.get("quote") or ""),
                        "content_sha256": str(ev.get("content_sha256") or ""),
                    })
            findings.append({
                "severity": norm_severity(item.get("severity")),
                "origin": str(item.get("origin") or "agent").strip().lower() or "agent",
                "path": str(item.get("path") or "").strip().lstrip("./"),
                "line": to_int(item.get("line") if item.get("line") is not None else item.get("start_line")),
                "summary": str(item.get("summary") or item.get("message") or "").strip(),
                "evidence": evidence,
            })
    return {
        "verdict": norm_verdict(verdict_obj.get("value") if verdict_obj else verdict_raw),
        "event": norm_event(raw_event),
        "summary": str(raw.get("summary") or ""),
        "findings": findings,
        "no_revisado": raw.get("no_revisado") if isinstance(raw.get("no_revisado"), list) else [],
    }


def normalize_validated(validated_review: dict[str, Any], verdict: str | None,
                        event: str | None) -> dict[str, Any]:
    findings = []
    for item in validated_review.get("findings") or []:
        if not isinstance(item, dict):
            continue
        evidence = []
        for ev in item.get("evidence") or []:
            if not isinstance(ev, dict):
                continue
            evidence.append({
                "path": str(ev.get("path") or "").strip().lstrip("./"),
                "line": to_int(ev.get("line")),
                "end_line": to_int(ev.get("end_line")),
                "quote": str(ev.get("quote") or ""),
                "content_sha256": str(ev.get("content_sha256") or ""),
            })
        findings.append({
            "severity": norm_severity(item.get("severity")),
            "origin": str(item.get("origin") or "agent").strip().lower() or "agent",
            "path": str(item.get("path") or "").strip().lstrip("./"),
            "line": to_int(item.get("start_line") if item.get("start_line") is not None else item.get("line")),
            "summary": str(item.get("summary") or "").strip(),
            "evidence": evidence,
        })
    return {
        "verdict": norm_verdict(verdict),
        "event": norm_event(event),
        "summary": str(validated_review.get("summary") or ""),
        "findings": findings,
        "no_revisado": validated_review.get("no_revisado") if isinstance(validated_review.get("no_revisado"), list) else [],
    }


def quote_matches_line(lines: list[str], line_no: int, quote: str) -> bool:
    if not (1 <= line_no <= len(lines)) or not quote.strip():
        return False
    q = norm_text(quote)
    if not q:
        return False
    if "\n" in quote or "\r" in quote:
        span = max(1, len(quote.strip().splitlines()))
        block = "\n".join(lines[line_no - 1:line_no - 1 + span])
        if q in norm_text(block):
            return True
    return q in norm_text(lines[line_no - 1])


def verify_evidence(snapshot: Path, evidence: dict[str, Any]) -> bool:
    path = evidence.get("path") or ""
    line_no = evidence.get("line")
    if not path or not isinstance(line_no, int):
        return False
    snap = snapshot.resolve()
    target = (snap / path).resolve()
    if target != snap and snap not in target.parents:
        return False
    if not target.is_file():
        return False
    try:
        raw = target.read_bytes()
        content = raw.decode("utf-8", errors="replace")
    except OSError:
        return False
    expected_hash = str(evidence.get("content_sha256") or "").strip().lower()
    if expected_hash:
        if expected_hash.startswith("sha256:"):
            expected_hash = expected_hash[len("sha256:"):]
        if expected_hash != hashlib.sha256(raw).hexdigest():
            return False
    lines = content.split("\n")
    if content.endswith("\n"):
        lines = lines[:-1]
    end_line = evidence.get("end_line")
    quote = str(evidence.get("quote") or "")
    if isinstance(end_line, int) and end_line >= line_no:
        if end_line > len(lines):
            return False
        cited = "\n".join(lines[line_no - 1:end_line])
        return norm_text(cited) == norm_text(quote) and norm_text(quote) != ""
    return quote_matches_line(lines, line_no, quote)


def finding_matches(pred: dict[str, Any], expected: dict[str, Any]) -> bool:
    if pred.get("severity") != norm_severity(expected.get("severity")):
        return False
    if pred.get("path", "").lstrip("./") != str(expected.get("path") or "").lstrip("./"):
        return False
    exp_line = to_int(expected.get("line"))
    if exp_line is not None and pred.get("line") is not None:
        return abs(pred["line"] - exp_line) <= 5
    return True


def pack_health_origins(pack: dict[str, Any]) -> set[str]:
    """Orígenes no-agent de los hechos de salud del pack (F4): los findings de estos origins
    son acknowledgments y no cuentan como hallazgos de código.

    `limits.truncated` (attention/agent) queda FUERA a propósito: `agent` es el origin por
    defecto de los hallazgos de código, así que clasificarlo como ack-origin eximiría de FP a
    cualquier hallazgo del revisor. Su acknowledgment cuenta como hallazgo normal (al ser
    attention basta un `nit`, que no infla false_positives, que sólo mide blocker/important)."""
    origins: set[str] = set()
    ci_state = (pack.get("ci") or {}).get("state")
    if ci_state in ("failure", "error", "pending", "no_checks", "unavailable"):
        origins.add("ci")
    specs = pack.get("specs") or {}
    validation = specs.get("validation") or {}
    exit_code = validation.get("exit_code")
    specs_status = specs.get("status")
    if specs_status == "unavailable" or (specs_status == "ran" and exit_code is None) or (
        specs_status == "ran" and isinstance(exit_code, int) and exit_code != 0
    ):
        origins.add("spec")
    if (pack.get("policy") or {}).get("status") == "invalid":
        origins.add("policy")
    analyzers = (pack.get("coverage") or {}).get("analyzers") or []
    if any(isinstance(a, dict) and a.get("status") in ("timed_out", "parse_failed", "unavailable")
           for a in analyzers):
        origins.add("tool")
    return origins


def evaluate_run(case: dict[str, Any], review: dict[str, Any], snapshot: Path) -> dict[str, Any]:
    expected_findings = case.get("expected_findings") or []
    expected_verdict = case.get("expected_verdict")
    expected_event = case.get("expected_event")
    all_findings = review["findings"]
    # F4: los findings de acknowledgment de salud del pack (de origen no-agent) no son
    # hallazgos de código; las métricas de revisión (blockers, FP, evidencia) se calculan
    # sobre origin agent y sobre los no-agent cuyo origin NO es un hecho presente en el
    # pack del caso (un importante falso etiquetado `spec`/`tool` sigue contando). El
    # acknowledgment de `limits.truncated` es origin agent y por eso cuenta como hallazgo.
    ack_origins = set(case.get("_ack_origins") or [])
    findings = [
        f for f in all_findings
        if (f.get("origin") or "agent") == "agent" or f.get("origin") not in ack_origins
    ]
    acknowledgment_findings = len(all_findings) - len(findings)

    expected_blockers = [f for f in expected_findings if norm_severity(f.get("severity")) == "blocker"]
    pred_blockers = [f for f in findings if f.get("severity") == "blocker"]
    blocker_hits = 0
    matched_expected_idx: set[int] = set()
    for exp in expected_findings:
        for i, pred in enumerate(findings):
            if finding_matches(pred, exp):
                matched_expected_idx.add(i)
                if norm_severity(exp.get("severity")) == "blocker":
                    blocker_hits += 1
                break
    if expected_blockers:
        blocker_recall = min(1.0, blocker_hits / len(expected_blockers))
    else:
        blocker_recall = None
    expected_recall = (len(matched_expected_idx) / len(expected_findings)) if expected_findings else None

    fp = 0
    for i, pred in enumerate(findings):
        if pred.get("severity") not in ("blocker", "important"):
            continue
        if i not in matched_expected_idx:
            fp += 1

    total_ev = 0
    valid_ev = 0
    findings_with_evidence = 0
    for pred in findings:
        evs = pred.get("evidence") or []
        if evs:
            findings_with_evidence += 1
        for ev in evs:
            total_ev += 1
            if verify_evidence(snapshot, ev):
                valid_ev += 1
    if total_ev:
        evidence_validity = valid_ev / total_ev
    else:
        evidence_validity = 1.0 if not findings else 0.0
    findings_with_evidence_ratio = (
        findings_with_evidence / len(findings) if findings else 1.0
    )

    return {
        "verdict": review["verdict"],
        "event": review["event"],
        "verdict_ok": review["verdict"] == expected_verdict,
        "event_ok": review["event"] == expected_event,
        "expected_verdict": expected_verdict,
        "expected_event": expected_event,
        "blocker_recall": blocker_recall,
        "expected_recall": expected_recall,
        "false_positives": fp,
        "evidence_total": total_ev,
        "evidence_valid": valid_ev,
        "evidence_validity": evidence_validity,
        "findings_with_evidence": findings_with_evidence_ratio,
        "findings_count": len(findings),
        "acknowledgment_findings": acknowledgment_findings,
    }


def run_reviewer(cmd: list[str], timeout_s: int, cwd: Path) -> tuple[str, str, int, float]:
    start = time.monotonic()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, cwd=str(cwd))
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return proc.stdout, proc.stderr, proc.returncode, elapsed_ms
    except subprocess.TimeoutExpired as exc:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        stdout = exc.stdout.decode() if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        stderr = exc.stderr.decode() if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        return stdout, stderr + f"\nTIMEOUT after {timeout_s}s", 124, elapsed_ms


def build_case_pack(snapshot: Path, case: dict[str, Any], head_sha: str,
                    pack_file: Path, timeout_s: int = 180) -> dict[str, Any]:
    """Construye el ReviewPack congelado del snapshot local con el build de tecolote."""
    cmd = [
        "node", str(SCRIPT_DIR / "eval_tools.mjs"), "pack",
        "--repo-dir", str(snapshot),
        "--repo", case["repo"],
        "--pr", str(case.get("pr") or 0),
        "--base", case["base_sha"],
        "--head", head_sha,
        "--out", str(pack_file),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, cwd=str(REPO_ROOT))
    if proc.returncode != 0:
        err = redact_secrets((proc.stderr or proc.stdout or "").strip()[:500])
        raise RuntimeError(f"eval pack failed rc={proc.returncode}: {err}")
    return json.loads(pack_file.read_text(encoding="utf-8"))


def execute_case(case: dict[str, Any], args: argparse.Namespace, profile: str, k: int) -> dict[str, Any]:
    cid = case["id"]
    if not args.quiet:
        print(f"[{cid}] preparing snapshot...", flush=True)
    case_dir: Path | None = None
    case_result: dict[str, Any] = {
        "id": cid,
        "kind": case.get("kind", "real"),
        "repo": case["repo"],
        "base_sha": case["base_sha"],
        "expected_verdict": case.get("expected_verdict"),
        "expected_event": case.get("expected_event"),
        "runs": [],
        "errors": [],
    }
    try:
        case_dir, snapshot, diff_file, actual_head = materialize_case(case, args, args.repo_root, args.repo_cache, args.scratch_root)
        pack_file = case_dir / "pack.json"
        pack = build_case_pack(snapshot, case, actual_head, pack_file)
        pack_hash = str(pack.get("pack_hash") or "")
        case_result["head_sha"] = actual_head
        case_result["pack_hash"] = pack_hash
        for i in range(k):
            prompt_file = case_dir / f"prompt-{i}.txt"
            render_prompt(args.prompt_template, case, snapshot, diff_file, prompt_file,
                          pack_file=pack_file, pack_hash=pack_hash, head_sha=actual_head)
            cmd = build_reviewer_cmd(args, profile, prompt_file, case, snapshot, diff_file)
            if not args.quiet:
                print(f"[{cid}] run {i + 1}/{k}...", flush=True)
            stdout, stderr, returncode, wall_ms = run_reviewer(cmd, args.timeout, REPO_ROOT)
            text, tokens, duration_ms, _ = parse_stream_output(stdout)
            raw_review = extract_json_object(text)
            run_result: dict[str, Any] = {
                "run": i + 1,
                "returncode": returncode,
                "wall_ms": wall_ms,
                "duration_ms": duration_ms if duration_ms is not None else wall_ms,
                "tokens": tokens,
                "parse_ok": False,
                "schema_valid": False,
                "stderr_tail": redact_secrets(stderr[-600:]) if stderr else "",
            }
            if returncode != 0:
                run_result["error"] = f"reviewer exited {returncode}"
                case_result["errors"].append(run_result["error"])
            elif raw_review is None:
                run_result["error"] = "no review JSON found in output"
                case_result["errors"].append(run_result["error"])
            else:
                raw_path = case_dir / f"review-{i}.json"
                raw_path.write_text(json.dumps(raw_review, ensure_ascii=False), encoding="utf-8")
                validation_path = case_dir / f"validation-{i}.json"
                vproc = subprocess.run(
                    [
                        "node", str(SCRIPT_DIR / "eval_tools.mjs"), "validate",
                        "--review", str(raw_path),
                        "--head-dir", str(snapshot),
                        "--pack", str(pack_file),
                        "--author", case.get("author", "unknown"),
                        "--out", str(validation_path),
                    ],
                    capture_output=True, text=True, timeout=args.timeout, cwd=str(REPO_ROOT),
                )
                if vproc.returncode != 0 or not validation_path.is_file():
                    run_result["error"] = f"validateReview failed rc={vproc.returncode}: {redact_secrets((vproc.stderr or '')[:300])}"
                    case_result["errors"].append(run_result["error"])
                else:
                    validation = json.loads(validation_path.read_text(encoding="utf-8"))
                    run_result["schema_valid"] = bool(validation.get("valid"))
                    if validation.get("valid") and isinstance(validation.get("review"), dict):
                        review = normalize_validated(
                            validation["review"], validation.get("verdict"), validation.get("event")
                        )
                    else:
                        review = normalize_review(raw_review)
                        msgs = "; ".join(
                            f"{e.get('field')}: {e.get('message')}"
                            for e in (validation.get("errors") or [])[:3]
                            if isinstance(e, dict)
                        )
                        case_result["errors"].append(f"schema invalid: {msgs or 'unknown'}")
                    run_result["parse_ok"] = True
                    run_result["review"] = review
                    run_result.update(evaluate_run({**case, "_ack_origins": sorted(pack_health_origins(pack))}, review, snapshot))
                    if review["verdict"] not in VERDICTS:
                        case_result["errors"].append(f"unknown verdict: {raw_review.get('verdict')!r}")
                    if review["event"] not in EVENTS and review["event"] != "approve":
                        case_result["errors"].append(f"unknown event: {raw_review.get('event')!r}")
            if not args.quiet:
                print(f"[{cid}] run {i + 1}/{k} done rc={returncode} schema={run_result.get('schema_valid')} {wall_ms / 1000:.1f}s", flush=True)
            case_result["runs"].append(run_result)
    except Exception as exc:  # keep the loop going; report the case as errored
        case_result["errors"].append(redact_secrets(str(exc)))
    finally:
        if case_dir is not None and not args.keep_snapshots:
            shutil.rmtree(case_dir, ignore_errors=True)
    return case_result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate tecolote reviewer over golden cases.")
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--prompt-template", type=Path, default=DEFAULT_PROMPT)
    parser.add_argument("--k", type=int, default=None, help="runs per case (default: YAML defaults.k)")
    parser.add_argument("--only", default="", help="comma-separated case ids")
    parser.add_argument("--profile", default=None)
    parser.add_argument("--repo-root", type=Path, default=Path(os.environ.get("EVAL_REPO_ROOT", "~/repos")).expanduser())
    parser.add_argument("--repo-cache", type=Path, default=Path(os.environ.get("EVAL_REPO_CACHE", "~/.cache/tecolote-eval/repos")).expanduser())
    parser.add_argument("--remote-base", default=os.environ.get("EVAL_GIT_REMOTE_BASE", ""))
    parser.add_argument("--scratch-root", type=Path, default=Path(os.environ.get("EVAL_SCRATCH_DIR", "~/.config/tecolote/cache/scratch")).expanduser())
    parser.add_argument("--reviewer-cmd", default=os.environ.get("EVAL_REVIEWER_CMD", ""),
                        help="override reviewer command; placeholders {prompt_file},{snapshot_dir},{diff_file},{case_id},{repo}")
    parser.add_argument("--timeout", type=int, default=480, help="seconds per reviewer run")
    parser.add_argument("--max-turns", type=int, default=40)
    parser.add_argument("--jobs", type=int, default=1, help="parallel cases (default 1)")
    parser.add_argument("--report", type=Path, default=None)
    parser.add_argument("--out-results", type=Path, default=None)
    parser.add_argument("--from-results", type=Path, default=None,
                        help="re-render the report from an existing --out-results JSON (no reviewer runs)")
    parser.add_argument("--keep-snapshots", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args(argv)

    if args.from_results is not None:
        payload = json.loads(args.from_results.read_text(encoding="utf-8"))
        for cr in payload.get("cases", []):
            runs = cr.get("runs") or []
            ok_runs = [r for r in runs if r.get("parse_ok")]
            cr.setdefault(
                "acknowledgment_findings_mean",
                statistics.fmean([r.get("acknowledgment_findings", 0) for r in ok_runs]) if ok_runs else 0.0,
            )
        all_runs = [r for cr in payload.get("cases", []) for r in cr.get("runs") or []]
        ok_all = [r for r in all_runs if r.get("parse_ok")]
        overall = payload.setdefault("overall", {})
        overall.setdefault("acknowledgment_findings_total", sum(r.get("acknowledgment_findings", 0) for r in all_runs))
        overall.setdefault(
            "acknowledgment_findings_per_run",
            sum(r.get("acknowledgment_findings", 0) for r in all_runs) / max(1, len(ok_all)),
        )
        report_md = render_report(payload)
        print(report_md)
        if args.report:
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(report_md + "\n", encoding="utf-8")
        return 0 if overall.get("parse_errors", 0) == 0 else 1

    cases_doc = load_cases(args.cases)
    defaults = cases_doc.get("defaults") or {}
    k = args.k if args.k is not None else int(defaults.get("k", 3))
    profile = args.profile or defaults.get("reviewer_profile") or "revisor-de-codigo"
    cases = cases_doc["cases"]
    if args.only:
        wanted = {x.strip() for x in args.only.split(",") if x.strip()}
        cases = [c for c in cases if c["id"] in wanted]
        if not cases:
            print(f"no cases matched --only {args.only}", file=sys.stderr)
            return 2
    args.scratch_root.mkdir(parents=True, exist_ok=True)

    started = dt.datetime.now().astimezone()
    if not args.quiet:
        print(f"running {len(cases)} case(s), k={k}, jobs={max(1, args.jobs)}", flush=True)
    if args.jobs > 1:
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            results = list(pool.map(lambda c: execute_case(c, args, profile, k), cases))
    else:
        results = [execute_case(case, args, profile, k) for case in cases]

    # Aggregate per case
    for cr in results:
        runs = cr["runs"]
        ok_runs = [r for r in runs if r.get("parse_ok")]
        verdicts = [r.get("verdict") for r in ok_runs]
        events = [r.get("event") for r in ok_runs]
        cr["verdict_stability"] = 1.0 if (len(runs) == k and verdicts and len(set(verdicts)) == 1 and verdicts[0] is not None) else 0.0
        cr["event_stability"] = 1.0 if (len(runs) == k and events and len(set(events)) == 1 and events[0] is not None) else 0.0
        cr["modal_verdict"] = max(set(verdicts), key=verdicts.count) if verdicts else None
        cr["modal_event"] = max(set(events), key=events.count) if events else None
        cr["verdict_accuracy"] = (sum(1 for r in ok_runs if r.get("verdict_ok")) / len(runs)) if runs else 0.0
        cr["event_accuracy"] = (sum(1 for r in ok_runs if r.get("event_ok")) / len(runs)) if runs else 0.0
        recalls = [r["blocker_recall"] for r in ok_runs if r.get("blocker_recall") is not None]
        cr["blocker_recall"] = statistics.fmean(recalls) if recalls else None
        exp_recalls = [r["expected_recall"] for r in ok_runs if r.get("expected_recall") is not None]
        cr["expected_recall"] = statistics.fmean(exp_recalls) if exp_recalls else None
        cr["false_positives_mean"] = statistics.fmean([r.get("false_positives", 0) for r in ok_runs]) if ok_runs else 0.0
        cr["evidence_validity"] = statistics.fmean([r.get("evidence_validity", 0.0) for r in ok_runs]) if ok_runs else 0.0
        cr["latency_s_mean"] = statistics.fmean([r.get("duration_ms", 0) for r in ok_runs]) / 1000.0 if ok_runs else 0.0
        all_tokens = [r.get("tokens", {}).get("total", 0) for r in ok_runs if isinstance(r.get("tokens"), dict)]
        cr["tokens_mean"] = statistics.fmean(all_tokens) if all_tokens else 0.0
        cr["tokens_total"] = sum(all_tokens)
        cr["parse_errors"] = sum(1 for r in runs if not r.get("parse_ok"))
        cr["schema_valid"] = (sum(1 for r in runs if r.get("schema_valid")) / len(runs)) if runs else 0.0
        cr["acknowledgment_findings_mean"] = (
            statistics.fmean([r.get("acknowledgment_findings", 0) for r in ok_runs]) if ok_runs else 0.0
        )

    # Aggregate overall
    total_runs = sum(len(cr["runs"]) for cr in results)
    ok_runs_all = [r for cr in results for r in cr["runs"] if r.get("parse_ok")]
    expected_blocker_runs = [r for r in ok_runs_all if r.get("blocker_recall") is not None]
    overall = {
        "cases": len(results),
        "runs_planned": len(cases) * k,
        "runs_completed": total_runs,
        "runs_parsed": len(ok_runs_all),
        "parse_errors": sum(cr["parse_errors"] for cr in results),
        "case_errors": sum(len(cr["errors"]) for cr in results),
        "schema_validity": (
            len([r for r in [run for cr in results for run in cr["runs"]] if r.get("schema_valid")])
            / max(1, len([r for cr in results for r in cr["runs"]]))
        ),
        "verdict_stability": statistics.fmean([cr["verdict_stability"] for cr in results]) if results else 0.0,
        "event_stability": statistics.fmean([cr["event_stability"] for cr in results]) if results else 0.0,
        "verdict_accuracy": statistics.fmean([cr["verdict_accuracy"] for cr in results]) if results else 0.0,
        "event_accuracy": statistics.fmean([cr["event_accuracy"] for cr in results]) if results else 0.0,
        "blocker_recall": (
            statistics.fmean([r["blocker_recall"] for r in expected_blocker_runs])
            if expected_blocker_runs else None
        ),
        "evidence_validity": statistics.fmean([cr["evidence_validity"] for cr in results]) if results else 0.0,
        "false_positives_per_run": (
            statistics.fmean([r.get("false_positives", 0) for r in ok_runs_all]) if ok_runs_all else 0.0
        ),
        "latency_s_total": sum(r.get("duration_ms", 0) for cr in results for r in cr["runs"]) / 1000.0,
        "latency_s_mean": (
            statistics.fmean([r.get("duration_ms", 0) for r in ok_runs_all]) / 1000.0 if ok_runs_all else 0.0
        ),
        "tokens_total": sum(
            (r.get("tokens") or {}).get("total", 0) for cr in results for r in cr["runs"]
            if isinstance(r.get("tokens"), dict)
        ),
        "acknowledgment_findings_total": sum(
            r.get("acknowledgment_findings", 0) for cr in results for r in cr["runs"]
        ),
        "acknowledgment_findings_per_run": (
            sum(r.get("acknowledgment_findings", 0) for cr in results for r in cr["runs"])
            / max(1, len(ok_runs_all))
        ),
        "cost_usd": None,
    }

    payload = {
        "schema_version": 1,
        "started_at": started.isoformat(timespec="seconds"),
        "finished_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "cases_file": str(args.cases),
        "k": k,
        "profile": profile,
        "reviewer_cmd": args.reviewer_cmd or "hermes profile one-shot (default)",
        "overall": overall,
        "cases": results,
    }
    if args.out_results:
        args.out_results.parent.mkdir(parents=True, exist_ok=True)
        args.out_results.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    report_md = render_report(payload)
    print(report_md)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(report_md + "\n", encoding="utf-8")
    return 0 if overall["parse_errors"] == 0 else 1


def fmt_rate(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def render_report(payload: dict[str, Any]) -> str:
    o = payload["overall"]
    lines = [
        f"# Eval review — baseline {payload['started_at']}",
        "",
        f"- Perfil: `{payload['profile']}` · k={payload['k']} · casos={o['cases']} · runs={o['runs_planned']} · corrida `{payload['started_at']}` → `{payload.get('finished_at', '—')}`",
        f"- Review command: `{payload['reviewer_cmd']}`",
        f"- Costo: no reportado por el CLI (`cost_usd` queda en null); se reportan tokens y latencia reales.",
        "",
        "## Resumen",
        "",
        "| Métrica | Valor |",
        "|---|---|",
        f"| verdict stability (mismo verdict en las k corridas) | {fmt_rate(o['verdict_stability'])} |",
        f"| event stability | {fmt_rate(o['event_stability'])} |",
        f"| expected verdict accuracy | {fmt_rate(o['verdict_accuracy'])} |",
        f"| expected event accuracy | {fmt_rate(o['event_accuracy'])} |",
        f"| blocker recall (casos con blockers esperados) | {fmt_rate(o['blocker_recall'])} |",
        f"| evidence validity (citas verificadas contra el snapshot) | {fmt_rate(o['evidence_validity'])} |",
        f"| false positives por corrida (blocker/important no esperados) | {o['false_positives_per_run']:.2f} |",
        f"| parse errors | {o['parse_errors']} |",
        f"| schema v1 valid (validateReview) | {fmt_rate(o.get('schema_validity', 0.0))} |",
        f"| acknowledgment findings (no-agent, por corrida) | {o.get('acknowledgment_findings_per_run', 0.0):.2f} |",
        f"| errores de caso | {o['case_errors']} |",
        f"| latencia total | {o['latency_s_total']:.1f} s (media {o['latency_s_mean']:.1f} s/run) |",
        f"| tokens totales | {int(o['tokens_total']):,} |",
        "",
        "## Por caso",
        "",
        "| Caso | Tipo | k | Esperado (verdict/event) | Modal (verdict/event) | Estabilidad | Acierto verdict | Blocker recall | Evidencia válida | FP/corrida | Ack/corrida | Latencia | Parse err |",
        "|---|---|---:|---|---|---|---:|---:|---:|---:|---:|---:|---|",
    ]
    for cr in payload["cases"]:
        exp = f"{cr.get('expected_verdict') or '—'}/{cr.get('expected_event') or '—'}"
        modal = f"{cr.get('modal_verdict') or '—'}/{cr.get('modal_event') or '—'}"
        lines.append(
            "| {id} | {kind} | {k} | {exp} | {modal} | {stab} | {vacc} | {brec} | {ev} | {fp:.2f} | {ack:.2f} | {lat:.1f} s | {perr} |".format(
                id=cr["id"], kind=cr["kind"], k=len(cr["runs"]), exp=exp, modal=modal,
                stab=fmt_rate((cr["verdict_stability"] + cr["event_stability"]) / 2),
                vacc=fmt_rate(cr.get("verdict_accuracy")),
                brec=fmt_rate(cr.get("blocker_recall")),
                ev=fmt_rate(cr.get("evidence_validity")),
                fp=cr.get("false_positives_mean", 0.0),
                ack=cr.get("acknowledgment_findings_mean", 0.0),
                lat=cr.get("latency_s_mean", 0.0),
                perr=cr.get("parse_errors", 0),
            )
        )
    errors = [cr for cr in payload["cases"] if cr.get("errors")]
    if errors:
        lines += ["", "## Errores registrados", ""]
        for cr in errors:
            for err in cr["errors"][:5]:
                lines.append(f"- `{cr['id']}`: {redact_secrets(str(err))}")
    lines += [
        "",
        "## Notas",
        "",
        "- Casos reales: snapshot congelado en `base_sha..head_sha`; no se consultó Gitea ni CI en vivo.",
        "- Casos mutantes: parche sembrado sobre `base_sha` aplicado en snapshot temporal; sin PR upstream.",
        "- Evidencia válida = cada `{path,line,quote}` del finding existe y el quote normalizado está en la línea citada.",
        "- Costo: el CLI no expone USD en `stream-json`; se guardan tokens (`total`) y latencia.",
        "- Baselines idénticas sin LLM no son esperables en prosa; la métrica de estabilidad compara veredicto/event.",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    sys.exit(main())
