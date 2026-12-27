#!/usr/bin/env python3
"""Unit tests for evals/analyze_portfolio_feedback.py and the extractor parser (stdlib unittest)."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).parent


def _load(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


analyze_mod = _load("analyze_portfolio_feedback", "analyze_portfolio_feedback.py")
extract_mod = _load("extract_portfolio_corpus", "extract_portfolio_corpus.py")


class NormVerdictTests(unittest.TestCase):
    def test_seal_verdicts(self):
        for raw, expected in [
            ("looks_good", "looks_good"),
            ("looks_good_with_notes", "looks_good_with_notes"),
            ("changes_required", "changes_required"),
        ]:
            self.assertEqual(analyze_mod.norm_verdict({"verdict": raw}), expected)

    def test_prose_verdicts_longest_prefix_first(self):
        bodies = {
            "**Veredicto: se ve bien (con notas).**": "looks_good_with_notes",
            "**Veredicto: se ve bien.**": "looks_good",
            "**Veredicto: cambios requeridos.**": "changes_required",
        }
        for body, expected in bodies.items():
            self.assertEqual(analyze_mod.norm_verdict({"body": body}), expected)

    def test_proposal_metadata_fallback(self):
        review = {"body": "", "proposal": {"verdict": "looks_good_with_notes"}}
        self.assertEqual(analyze_mod.norm_verdict(review), "looks_good_with_notes")

    def test_unknown_body_is_none(self):
        self.assertIsNone(analyze_mod.norm_verdict({"body": "sin veredicto aqui"}))


class ExtractParserTests(unittest.TestCase):
    def test_parse_findings_block_with_continuation(self):
        body = (
            "## Hallazgos\n"
            "- **important** `F-1` — `apps/web/lib/x.ts:12`\n"
            "  resumen del hallazgo\n"
            "  segunda linea\n"
            "- **nit** `F-2` — `docs/a.md:3`\n"
            "  nota\n"
        )
        findings = extract_mod.parse_findings(body)
        self.assertEqual(len(findings), 2)
        self.assertEqual(findings[0]["severity"], "important")
        self.assertEqual(findings[0]["path"], "apps/web/lib/x.ts")
        self.assertEqual(findings[0]["line"], 12)
        self.assertIn("resumen del hallazgo", findings[0]["summary"])
        self.assertEqual(findings[1]["severity"], "nit")
        self.assertEqual(findings[1]["path"], "docs/a.md")


def _review(rid, submitted, findings, body="", user="tecolote-review", state="COMMENT", verdict=None):
    review = {
        "id": rid,
        "user": user,
        "state": state,
        "commit_id": "a" * 40,
        "submitted_at": submitted,
        "body": body,
        "findings": findings,
    }
    if verdict is not None:
        review["verdict"] = verdict
    return review


class ExtractorPaginationAndCliTests(unittest.TestCase):
    def test_api_get_all_recorre_paginas_de_50(self):
        calls = []

        def fake_api_get(base, path, token):
            calls.append(path)
            if "page=1" in path:
                return [{"id": i} for i in range(50)]
            if "page=2" in path:
                return [{"id": i} for i in range(50, 55)]
            return []

        with patch.object(extract_mod, "api_get", side_effect=fake_api_get):
            items = extract_mod.api_get_all("https://x/api/v1", "/repos/o/r/pulls/1/reviews", "tok")
        self.assertEqual(len(items), 55)
        self.assertEqual([c.rsplit("page=", 1)[1] for c in calls], ["1", "2"])

    def test_api_get_all_termina_cuando_pagina_devuelve_menos_de_50(self):
        def fake_api_get(base, path, token):
            return [{"id": 1}, {"id": 2}]

        with patch.object(extract_mod, "api_get", side_effect=fake_api_get) as m:
            items = extract_mod.api_get_all("https://x/api/v1", "/x", "tok")
        self.assertEqual(len(items), 2)
        self.assertEqual(m.call_count, 1)

    def test_main_falla_sin_api_base_sin_tocar_red(self):
        argv = ["extract", "--repo", "o/r", "--proposals-dir", "/nonexistent",
                "--token-env", "TEST_GITEA_TOKEN", "--api-base", ""]
        with patch.dict(os.environ, {"TEST_GITEA_TOKEN": "tok", "GITEA_API_BASE": ""}, clear=False):
            with patch.object(sys, "argv", argv):
                with patch.object(extract_mod, "api_get", side_effect=AssertionError("network")):
                    rc = extract_mod.main()
        self.assertEqual(rc, 1)

    def test_main_exige_repo_y_proposals_dir(self):
        for missing in (["--proposals-dir", "/nonexistent"], ["--repo", "o/r"]):
            argv = ["extract", "--token-env", "TEST_GITEA_TOKEN", "--api-base", "https://x/api/v1", *missing]
            with patch.dict(os.environ, {"TEST_GITEA_TOKEN": "tok"}, clear=False):
                with patch.object(sys, "argv", argv):
                    with patch.object(extract_mod, "api_get", side_effect=AssertionError("network")):
                        with self.assertRaises(SystemExit) as cm:
                            extract_mod.main()
            self.assertEqual(cm.exception.code, 2)

    def test_main_se_niega_a_escribir_dentro_de_un_checkout_git(self, tmp_path=None):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / ".git").mkdir()
            out = Path(d) / "corpus.json"
            rc = None
            argv = ["extract", "--repo", "o/r", "--proposals-dir", "/nonexistent",
                    "--token-env", "TEST_GITEA_TOKEN", "--api-base", "https://x/api/v1", "--out", str(out)]
            with patch.dict(os.environ, {"GITEA_TOKEN": "tok"}, clear=False):
                with patch.object(sys, "argv", argv):
                    with patch.object(extract_mod, "api_get", side_effect=AssertionError("network")):
                        rc = extract_mod.main()
            self.assertEqual(rc, 1)
            self.assertFalse(out.exists())


class AnalyzeTests(unittest.TestCase):
    def _corpus(self):
        return {
            "repo": "example/private-repo",
            "prs": [
                {
                    "number": 1,
                    "state": "closed",
                    "merged": True,
                    "merged_at": "2026-12-20T12:00:00+00:00",
                    "head_sha": "a" * 40,
                    "base_sha": "0" * 40,
                    "reviews": [
                        _review(11, "2026-12-20T10:00:00+00:00", [
                            {"id": "F-1", "severity": "important", "path": "apps/web/secret-feature/x.ts", "loc": "apps/web/secret-feature/x.ts:10", "line": 10, "summary": "algo"},
                            {"id": "F-2", "severity": "nit", "path": "openspec/changes/secret/tasks.md", "loc": "openspec/changes/secret/tasks.md:2", "line": 2, "summary": "nota"},
                        ], body="![tecolote review: looks_good_with_notes — con notas — commit aaaaaaaaaa]", verdict="looks_good_with_notes"),
                        _review(12, "2026-12-20T11:00:00+00:00", [
                            {"id": "F-1", "severity": "important", "path": "apps/web/secret-feature/x.ts", "loc": "apps/web/secret-feature/x.ts:10", "line": 10, "summary": "sigue"},
                        ], body="**Veredicto: se ve bien (con notas).**"),
                    ],
                },
                {"number": 2, "state": "open", "merged": False, "merged_at": None, "head_sha": "b" * 40, "base_sha": "0" * 40, "reviews": []},
            ],
        }

    def test_persistent_vs_resolved_and_sanitized_output(self):
        corpus = self._corpus()
        fb = analyze_mod.analyze(corpus, None)
        self.assertEqual(fb["findings"]["total"], 3)
        self.assertEqual(fb["findings"]["followup"], {"resolved": 1, "persistent": 1})
        self.assertEqual(fb["verdicts"]["looks_good_with_notes"], 2)
        blob = json.dumps(fb, ensure_ascii=False)
        self.assertNotIn("secret-feature", blob)
        self.assertNotIn("openspec/changes/secret", blob)
        self.assertNotIn("generated_at", blob)

    def test_input_corpus_is_not_mutated(self):
        corpus = self._corpus()
        before = json.dumps(corpus, sort_keys=True)
        analyze_mod.analyze(corpus, None)
        self.assertEqual(json.dumps(corpus, sort_keys=True), before)

    def test_markdown_report_has_no_private_paths(self):
        fb = analyze_mod.analyze(self._corpus(), None)
        md = analyze_mod.render_markdown(fb)
        self.assertNotIn("secret-feature", md)
        self.assertIn("Lecciones", md)


if __name__ == "__main__":
    unittest.main()
