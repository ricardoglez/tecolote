#!/usr/bin/env python3
"""Unit tests for evals/eval-review.py (stdlib unittest; no network required)."""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import quote

MODULE_PATH = Path(__file__).with_name("eval-review.py")
SPEC = importlib.util.spec_from_file_location("eval_review", MODULE_PATH)
assert SPEC and SPEC.loader
eval_review = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(eval_review)


class RedactionTests(unittest.TestCase):
    def test_redact_secrets_url_userinfo_and_token(self):
        token = "tok/+@=777"
        with patch.dict(os.environ, {"EVAL_GIT_TOKEN": token}, clear=False):
            raw = (
                f"fatal: unable to access 'http://x-access-token:{quote(token, safe='')}@127.0.0.1:1/x.git': "
                f"token={token}"
            )
            out = eval_review.redact_secrets(raw)
        self.assertNotIn(token, out)
        self.assertNotIn(quote(token, safe=""), out)
        self.assertIn("http://***@127.0.0.1:1/x.git", out)

    def test_failed_clone_error_does_not_leak_token(self):
        token = "tok/+@=777"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"EVAL_GIT_TOKEN": token}):
            root = Path(tmp) / "root"
            root.mkdir()
            cache = Path(tmp) / "cache"
            with self.assertRaises(RuntimeError) as ctx:
                eval_review.find_repo("example/nonexistent", root, cache, "http://127.0.0.1:1")
        message = str(ctx.exception)
        self.assertNotIn(token, message)
        self.assertNotIn(quote(token, safe=""), message)
        self.assertIn("***", message)


class TempDirCleanupTests(unittest.TestCase):
    def test_materialize_case_cleans_scratch_dir_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "root"
            repo = root / "gitea" / "demo"
            repo.mkdir(parents=True)
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            (repo / "f.txt").write_text("hola\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "f.txt"], check=True)
            subprocess.run(
                ["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=t@e.test",
                 "commit", "-q", "-m", "init"],
                check=True,
            )
            scratch = Path(tmp) / "scratch"
            scratch.mkdir()
            case = {
                "id": "cleanup-test",
                "repo": "example/demo",
                "base_sha": "0" * 40,
                "head_sha": "0" * 40,
                "kind": "real",
            }
            args = SimpleNamespace(remote_base="")
            with self.assertRaises(RuntimeError):
                eval_review.materialize_case(case, args, root, Path(tmp) / "cache", scratch)
            self.assertEqual(list(scratch.iterdir()), [])


class ParsingTests(unittest.TestCase):
    def test_norm_verdict_variants(self):
        self.assertEqual(eval_review.norm_verdict("changes required"), "changes_required")
        self.assertEqual(eval_review.norm_verdict("cambios requeridos"), "changes_required")
        self.assertEqual(eval_review.norm_verdict("looks good with notes"), "looks_good_with_notes")
        self.assertEqual(eval_review.norm_verdict("con notas"), "looks_good_with_notes")
        self.assertEqual(eval_review.norm_verdict("looks_good"), "looks_good")
        self.assertIsNone(eval_review.norm_verdict("approve"))

    def test_quote_matches_single_and_multiline(self):
        lines = ["const x = 1;", "const y = 2;"]
        self.assertTrue(eval_review.quote_matches_line(lines, 1, "  const x = 1; "))
        self.assertTrue(eval_review.quote_matches_line(lines, 1, "const x = 1;\nconst y = 2;"))
        self.assertFalse(eval_review.quote_matches_line(lines, 1, "const z = 9;"))
        self.assertFalse(eval_review.quote_matches_line(lines, 99, "const x = 1;"))

    def test_normalize_review_v3_objects_and_evidence(self):
        raw = {
            "schema_version": "1",
            "head_sha": "a" * 40,
            "pack_hash": "b" * 64,
            "findings": [
                {
                    "id": "F-1",
                    "severity": "important",
                    "category": "correctness",
                    "origin": "agent",
                    "path": "src/a.ts",
                    "start_line": 12,
                    "summary": "falta validación",
                    "evidence": [
                        {"path": "src/a.ts", "line": 12, "end_line": 13,
                         "quote": "const x = 1;", "content_sha256": "c" * 64}
                    ],
                }
            ],
            "verdict": {"value": "looks_good_with_notes", "event": "comment"},
        }
        review = eval_review.normalize_review(raw)
        self.assertEqual(review["verdict"], "looks_good_with_notes")
        self.assertEqual(review["event"], "comment")
        self.assertEqual(review["findings"][0]["line"], 12)
        self.assertEqual(review["findings"][0]["evidence"][0]["end_line"], 13)
        self.assertEqual(review["findings"][0]["evidence"][0]["content_sha256"], "c" * 64)

    def test_parse_plain_json_stub_output(self):
        payload = '{"schema_version":"1","findings":[],"verdict":{"value":"looks_good","event":"comment"}}'
        text, tokens, duration_ms, exit_code = eval_review.parse_stream_output(payload + "\n")
        self.assertIsNotNone(eval_review.extract_json_object(text))
        self.assertEqual(tokens, {})
        self.assertIsNone(duration_ms)
        self.assertIsNone(exit_code)

    def test_verify_evidence_v3_requires_hash_and_range_quote(self):
        import hashlib
        with tempfile.TemporaryDirectory() as tmp:
            snap = Path(tmp)
            data = b"line one\nline two\nline three\n"
            (snap / "a.ts").write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            ev = {"path": "a.ts", "line": 1, "end_line": 2,
                  "quote": "line one\nline two", "content_sha256": digest}
            self.assertTrue(eval_review.verify_evidence(snap, ev))
            self.assertTrue(eval_review.verify_evidence(snap, {**ev, "quote": "line one line two"}))
            self.assertFalse(eval_review.verify_evidence(snap, {**ev, "content_sha256": "0" * 64}))
            self.assertFalse(eval_review.verify_evidence(snap, {**ev, "quote": "line one"}))
            self.assertFalse(eval_review.verify_evidence(snap, {**ev, "end_line": 9}))



class EvalToolsIdentityTests(unittest.TestCase):
    """eval_tools.mjs validate toma la identidad del fixture (pack + HEAD real), nunca del Review."""

    def _repo(self, tmp: str) -> Path:
        repo = Path(tmp) / "snap"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        (repo / "a.txt").write_text("hola\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "a.txt"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=t@e.test",
             "commit", "-q", "-m", "init"],
            check=True,
        )
        return repo

    def _head(self, repo: Path) -> str:
        out = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"],
                             capture_output=True, text=True, check=True).stdout
        return out.strip()

    def _tools(self, *args: str) -> subprocess.CompletedProcess:
        cmd = ["node", str(Path(__file__).with_name("eval_tools.mjs")), *args]
        return subprocess.run(cmd, capture_output=True, text=True)

    def _review(self, tmp: str, head_sha: str, pack_hash: str) -> Path:
        path = Path(tmp) / "review.json"
        path.write_text(json.dumps({
            "schema_version": "1",
            "head_sha": head_sha,
            "pack_hash": pack_hash,
            "findings": [],
            "verdict": {"value": "looks_good", "event": "comment"},
        }), encoding="utf-8")
        return path

    def _pack(self, tmp: str, head_sha: str, pack_hash: str, ci_state: str = "success") -> Path:
        path = Path(tmp) / "pack.json"
        path.write_text(json.dumps({
            "head_sha": head_sha,
            "pack_hash": pack_hash,
            "ci": {"state": ci_state, "total_count": 0, "statuses": []},
            "specs": {
                "has_openspec": False,
                "status": "ran",
                "requirements": [],
                "validation": {"status": "ran", "exit_code": 0, "stdout": "", "stderr": ""},
            },
            "policy": {
                "status": "valid",
                "symbols": "none",
                "checks": [],
                "rules": [],
                "limits": {"max_files": 80, "max_diff_lines": 3000},
            },
            "coverage": {"analyzers": []},
            "limits": {"max_files": 80, "max_diff_lines": 3000, "truncated": False, "omitted": []},
        }), encoding="utf-8")
        return path

    def test_missing_pack_is_an_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = self._repo(tmp)
            head = self._head(repo)
            review = self._review(tmp, head, "b" * 64)
            proc = self._tools("validate", "--review", str(review), "--head-dir", str(repo),
                               "--author", "t", "--out", str(Path(tmp) / "out.json"))
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("--pack", proc.stderr)

    def test_review_with_other_head_and_pack_does_not_validate(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = self._repo(tmp)
            head = self._head(repo)
            pack = self._pack(tmp, head, "b" * 64)
            review = self._review(tmp, "a" * 40, "c" * 64)
            out = Path(tmp) / "out.json"
            proc = self._tools("validate", "--review", str(review), "--head-dir", str(repo),
                               "--pack", str(pack), "--author", "t", "--out", str(out))
            self.assertEqual(proc.returncode, 0, proc.stderr)
            validation = json.loads(out.read_text(encoding="utf-8"))
            self.assertFalse(validation["valid"])
            fields = [e.get("field") for e in validation["errors"]]
            self.assertIn("head_sha", fields)
            self.assertIn("pack_hash", fields)

    def test_review_matching_fixture_validates(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = self._repo(tmp)
            head = self._head(repo)
            pack = self._pack(tmp, head, "b" * 64)
            review = self._review(tmp, head, "b" * 64)
            out = Path(tmp) / "out.json"
            proc = self._tools("validate", "--review", str(review), "--head-dir", str(repo),
                               "--pack", str(pack), "--author", "t", "--out", str(out))
            self.assertEqual(proc.returncode, 0, proc.stderr)
            validation = json.loads(out.read_text(encoding="utf-8"))
            self.assertTrue(validation["valid"], validation.get("errors"))

    def test_pack_health_acknowledgment_is_enforced_by_eval_tools(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = self._repo(tmp)
            head = self._head(repo)
            # El pack offline del eval trae ci: unavailable ⇒ hecho ci.unavailable (attention/ci).
            pack = self._pack(tmp, head, "b" * 64, ci_state="unavailable")
            review = self._review(tmp, head, "b" * 64)
            out = Path(tmp) / "out.json"
            proc = self._tools("validate", "--review", str(review), "--head-dir", str(repo),
                               "--pack", str(pack), "--author", "t", "--out", str(out))
            self.assertEqual(proc.returncode, 0, proc.stderr)
            validation = json.loads(out.read_text(encoding="utf-8"))
            self.assertFalse(validation["valid"])
            messages = [e.get("message") for e in validation["errors"]]
            self.assertTrue(any("health_unacknowledged:ci.unavailable" in (m or "") for m in messages),
                            messages)

            ack_review = Path(tmp) / "review-ack.json"
            ack_review.write_text(json.dumps({
                "schema_version": "1",
                "head_sha": head,
                "pack_hash": "b" * 64,
                "findings": [{
                    "id": "F-1",
                    "severity": "nit",
                    "category": "other",
                    "origin": "ci",
                    "path": "a.txt",
                    "start_line": 1,
                    "summary": "CI unavailable en el pack offline",
                    "evidence": [],
                }],
                "verdict": {"value": "looks_good", "event": "comment"},
            }), encoding="utf-8")
            proc = self._tools("validate", "--review", str(ack_review), "--head-dir", str(repo),
                               "--pack", str(pack), "--author", "t", "--out", str(out))
            self.assertEqual(proc.returncode, 0, proc.stderr)
            validation = json.loads(out.read_text(encoding="utf-8"))
            self.assertTrue(validation["valid"], validation.get("errors"))

    def test_pack_head_must_match_real_head(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = self._repo(tmp)
            pack = self._pack(tmp, "d" * 40, "b" * 64)
            review = self._review(tmp, "d" * 40, "b" * 64)
            proc = self._tools("validate", "--review", str(review), "--head-dir", str(repo),
                               "--pack", str(pack), "--author", "t", "--out", str(Path(tmp) / "out.json"))
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("does not match HEAD", proc.stderr)


class MetricsTests(unittest.TestCase):
    def test_acknowledgment_findings_do_not_count_as_code_findings(self):
        review = eval_review.normalize_review({
            "findings": [
                {"id": "F-1", "severity": "nit", "category": "other", "origin": "ci",
                 "path": "a.txt", "start_line": 1, "summary": "CI unavailable", "evidence": []},
            ],
            "verdict": {"value": "looks_good", "event": "comment"},
        })
        self.assertEqual(review["findings"][0]["origin"], "ci")
        run = eval_review.evaluate_run(
            {"expected_verdict": "looks_good", "expected_event": "comment", "expected_findings": [],
             "_ack_origins": ["ci"]},
            review,
            Path("/nonexistent"),
        )
        self.assertEqual(run["acknowledgment_findings"], 1)
        self.assertEqual(run["findings_count"], 0)
        self.assertEqual(run["false_positives"], 0)
        self.assertEqual(run["evidence_validity"], 1.0)
        self.assertTrue(run["verdict_ok"])

    def test_non_agent_finding_without_pack_fact_still_counts(self):
        review = eval_review.normalize_review({
            "findings": [
                {"id": "F-1", "severity": "important", "category": "spec", "origin": "spec",
                 "path": "a.txt", "start_line": 1, "summary": "supuesto hallazgo", "evidence": []},
            ],
            "verdict": {"value": "looks_good_with_notes", "event": "comment"},
        })
        run = eval_review.evaluate_run(
            {"expected_verdict": "looks_good", "expected_event": "comment", "expected_findings": [],
             "_ack_origins": ["ci"]},
            review,
            Path("/nonexistent"),
        )
        self.assertEqual(run["acknowledgment_findings"], 0)
        self.assertEqual(run["findings_count"], 1)
        self.assertEqual(run["false_positives"], 1)

    def test_pack_health_origins_from_offline_pack(self):
        pack = {
            "ci": {"state": "unavailable"},
            "specs": {"status": "ran", "validation": {"exit_code": 0}},
            "policy": {"status": "missing"},
            "coverage": {"analyzers": [{"tool": "tsc", "status": "skipped"}]},
            "limits": {"truncated": False},
        }
        self.assertEqual(eval_review.pack_health_origins(pack), {"ci"})
        self.assertEqual(
            eval_review.pack_health_origins({"ci": {"state": "success"}, "specs": {"status": "ran",
                                              "validation": {"exit_code": None}}}),
            {"spec"},
        )

    def test_truncated_pack_does_not_add_agent_ack_origin(self):
        # review 385 F-2: `agent` es el origin por defecto de los hallazgos de código; si
        # limits.truncated lo agregara a ack_origins, cualquier hallazgo del revisor quedaría
        # exento de FP y el ack de truncado desaparecería de las métricas.
        pack = {
            "ci": {"state": "success"},
            "specs": {"status": "ran", "validation": {"exit_code": 0}},
            "policy": {"status": "valid"},
            "coverage": {"analyzers": [{"tool": "tsc", "status": "skipped"}]},
            "limits": {"truncated": True},
        }
        self.assertEqual(eval_review.pack_health_origins(pack), set())
        review = eval_review.normalize_review({
            "findings": [
                {"id": "F-1", "severity": "nit", "category": "other", "origin": "agent",
                 "path": "a.txt", "start_line": 1, "summary": "pack truncado", "evidence": []},
            ],
            "verdict": {"value": "looks_good", "event": "comment"},
        })
        run = eval_review.evaluate_run(
            {"expected_verdict": "looks_good", "expected_event": "comment", "expected_findings": [],
             "_ack_origins": sorted(eval_review.pack_health_origins(pack))},
            review,
            Path("/nonexistent"),
        )
        self.assertEqual(run["acknowledgment_findings"], 0)
        self.assertEqual(run["findings_count"], 1)
        self.assertEqual(run["false_positives"], 0)


class LocalRepoIdentityTests(unittest.TestCase):
    """local_repo / local_repo_name / find_repo local_name (review 392 F-1/F-2)."""

    def test_local_repo_name_defaults_to_repo_basename(self):
        self.assertEqual(
            eval_review.local_repo_name({"repo": "example/tecolote-sandbox"}), "tecolote-sandbox"
        )
        self.assertEqual(
            eval_review.local_repo_name(
                {"repo": "example/tecolote-sandbox", "local_repo": "tecolote"}
            ),
            "tecolote",
        )

    def test_find_repo_honours_local_repo(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "root"
            (root / "tecolote" / ".git").mkdir(parents=True)
            (root / "tecolote-sandbox" / ".git").mkdir(parents=True)
            cache = Path(tmp) / "cache"
            self.assertEqual(
                eval_review.find_repo("example/tecolote-sandbox", root, cache, None, "tecolote"),
                root / "tecolote",
            )
            self.assertEqual(
                eval_review.find_repo("example/tecolote-sandbox", root, cache, None),
                root / "tecolote-sandbox",
            )

    def test_golden_cases_declare_local_repo(self):
        cases = eval_review.load_cases(Path(MODULE_PATH).with_name("golden-prs.yaml"))["cases"]
        local_repos = set()
        for case in cases:
            self.assertIsInstance(case.get("local_repo"), str, case.get("id"))
            self.assertTrue(str(case["local_repo"]).strip(), case.get("id"))
            self.assertEqual(case["repo"].count("/"), 1, case.get("id"))
            if case.get("kind") == "mutant":
                self.assertEqual(case["local_repo"], "tecolote", case.get("id"))
            local_repos.add(case["local_repo"])
        self.assertEqual(local_repos, {"tecolote", "workspace-map", "lora-bridge"})

    def test_materialize_case_uses_local_repo(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "root"
            repo = root / "tecolote"
            repo.mkdir(parents=True)
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            (repo / "a.txt").write_text("one\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "a.txt"], check=True)
            subprocess.run(
                ["git", "-C", str(repo), "-c", "user.name=T", "-c", "user.email=t@e.test",
                 "commit", "-q", "-m", "first"],
                check=True,
            )
            base = subprocess.run(
                ["git", "-C", str(repo), "rev-parse", "HEAD"],
                capture_output=True, text=True, check=True,
            ).stdout.strip()
            (repo / "b.txt").write_text("two\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "b.txt"], check=True)
            subprocess.run(
                ["git", "-C", str(repo), "-c", "user.name=T", "-c", "user.email=t@e.test",
                 "commit", "-q", "-m", "second"],
                check=True,
            )
            head = subprocess.run(
                ["git", "-C", str(repo), "rev-parse", "HEAD"],
                capture_output=True, text=True, check=True,
            ).stdout.strip()
            cache = Path(tmp) / "cache"
            scratch = Path(tmp) / "scratch"
            scratch.mkdir()
            case = {
                "id": "local-repo-test",
                "kind": "real",
                "repo": "example/tecolote-sandbox",
                "local_repo": "tecolote",
                "base_sha": base,
                "head_sha": head,
            }
            args = SimpleNamespace(remote_base=None)
            case_dir, snapshot, diff_file, actual_head = eval_review.materialize_case(
                case, args, root, cache, scratch
            )
            self.assertEqual(actual_head, head)
            self.assertTrue((snapshot / "b.txt").is_file())
            self.assertEqual((snapshot / "b.txt").read_text(encoding="utf-8"), "two\n")
            self.assertTrue(diff_file.is_file())
            self.assertNotEqual(diff_file.read_text(encoding="utf-8").strip(), "")


if __name__ == "__main__":
    unittest.main()
