# Changelog

All notable changes to **tecolote** are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Documentation

- **Eval harness identity split**: `evals/golden-prs.yaml` now declares `local_repo` (clone
  directory searched under `--repo-root`) separately from `repo` (public slug passed to packs and
  reports); the README commands pass `--repo-root` and `--profile`/`--reviewer-cmd` explicitly, and
  the mutant cases are documented as pinned to the frozen 0.3.0 public snapshot commit (`3eadf6e9…`,
  reachable from the origin's `espejo-publico-v0.3.0` branch and not yet in the GitHub mirror).
- **README field notes and comparison (EN/ES)**: the READMEs now include the dogfooding insights
  from 124 PRs (66 PRs reviewed, 119 reviews, 134 findings: 62% nits, 47% in docs/specs, 78%
  resolved across rounds, all `changes_required` PRs merged after 1–4 rounds), the golden-set
  numbers (92.3% verdict accuracy, 100% event accuracy, blocker recall and evidence validity,
  0.90 FP/run, ~60 s/run) and how tecolote differs from typical AI review bots (deterministic
  evidence-verified guardrails, never approves or merges, explicit pack-health acknowledgment,
  and a deterministic judge instead of an LLM judge).
- **README: golden set, OpenSpec-native and self-review (EN/ES)**: new sections detailing the
  deterministic eval harness (13 cases — 5 pinned real PRs + 8 mutants, k=3, offline deterministic
  judge, baseline vs v3/v4 metrics), how the ReviewPack treats `openspec/` specs as frozen evidence
  and gate facts (47% of findings in docs/specs; spec contradictions as blockers), and the
  architecture review that preceded the refactor (19 findings, 10 prioritized proposals, phases
  F0–F6 shipped as OpenSpec changes; the dossier itself is kept outside the repository). Both
  READMEs now have heading parity; internal hostnames and repo slugs were neutralized in evals, scripts and specs.

### Added

- **Durable publication store (`TECOLOTE_PUBLICATION_STORE`)** (F6): optional JSON-file-backed
  `PublicationStore` (`createDurablePublicationStore({ filePath })`, schema `{ version: 1, entries }`)
  so publication state survives restarts. Each mutation (`begin`/`complete`/`markUnknown`/`markReady`)
  writes a same-directory temp file plus atomic `rename` (creating the directory if missing); a
  persisted `submitting` entry is recovered as `unknown` with a recovery reason and reconciled by
  marker on the next call (review found on the PR ⇒ `submitted`, zero POST), while `submitted`,
  `unknown` and `ready` entries are kept. An invalid file (bad JSON, unexpected shape or
  `version !== 1`) fails closed with `ValidationError` and is never overwritten; `get` returns a copy;
  the file is created only on the first mutation and is not pruned. Without the env var the
  in-memory store is used. `README.md`/`README.es.md` document the variable.
- **Pack health and acknowledgment (gate `gate-review-health`)**: the pack now emits health facts
  (`computePackHealth`: CI failure/error/pending/no_checks/unavailable, specs failed/unavailable,
  invalid policy, degraded analyzers, truncated diff). `validate_review` and
  `publish_validated_review` require the Review to acknowledge every `attention|blocking` fact with a
  finding of that fact's `origin` (any severity for `attention`, `blocker|important` for `blocking`);
  a missing acknowledgment fails with `health_unacknowledged:<fact.id>`. A `health.relax:<fact.id>`
  rule in `policy.rules` relaxes `attention` facts only; local (`worktree_path`) validation is
  exempt. The verdict gate and the v1 renderer are unchanged.
- **Coverage `parse_failed`**: an analyzer (eslint, knip, dependency-cruiser, ast-grep) that prints
  malformed, non-JSON, truncated or empty-with-nonzero-exit output is recorded as
  `parse_failed` with no diagnostics instead of a clean `ran`.
- **`publish_validated_review`** (20th tool): validated, idempotent publication path for a Review JSON
  (v1 or v2). It builds the pack at the PR head, validates the Review against that identity and
  context, computes the verdict and event with the pure gate (never `approve`), renders and posts
  the review. Its input cannot carry `event`, `commit_id`, `worktree_path` or `publisher`: the
  publisher identity is resolved from the token via `GET /user` (token needs `read:user`).
  Idempotent per publication key `(owner, repo, head sha, source/evidence identity, canonical
  Review, gate version, rendered body)`; the published body ends with `<!-- tecolote-review:<key> -->`.
  Statuses: `submitted`, `already_published` (same `review_id`, no new POST), `unknown` (5xx/timeout,
  no automatic retry, reconciled against the PR reviews on the next call) and `stale_head` (nothing
  published); `force` skips the stored entry and publishes a new review. When the Review carries
  `prompt_hash` and `model`, a validated review is cached per source identity (v2: `source_hash`) and
  reused without revalidating evidence or calling the LLM; if only `evidence_hash` (CI) changed it is
  re-rendered with the current pack and `reasons` reports `evidence_changed` (use `force` to regenerate).
- **`get_review_evidence`** (19th tool): read-only query of the exact lines of a PR snapshot for up
  to 50 bounded ranges (`path`, `line`, optional `end_line` and `side` `new`/`old`), returning each
  `quote`, the `content_sha256` of that side and the snapshot identity (`head_sha`, `merge_base`,
  `source_hash`), optionally pinned with `expected_head_sha` / `expected_source_hash`. Ranges over
  400 lines and absolute or `..` paths are rejected; it never reads the caller checkout.

- **`ReviewContext` (shared worktree per head)**: `acquire({ owner, repo, headSha, worktree })` shares one clone and worktree per `(owner, repo, head_sha, base_sha)` inside the process (singleflight): concurrent callers wait on the same promise, each gets a lease (`dispose()` is idempotent, the last release lets `withWorktree` clean up in its `finally`), a failed cleanup is propagated through `dispose()` instead of being swallowed, and a failed clone discards the entry so the next acquire retries. `get_review_pack` + `validate_review`, and `publish_validated_review`'s pack + validation, now clone once per run.
- **`ReviewPackService.buildPack(query)`**: one shared orchestration for `get_review_pack` and `tecolote-review-pack` (byte-identical packs); `GITEA_BASE_URL`, `GITEA_TOKEN` and `TECOLOTE_OPENSPEC_BIN` are resolved only in `index.ts` / the CLI `main`, and the review tools are typed against `ReviewPackClient` / `GiteaReviewPort` ports injected by the composition root.
- **`src/review/yaml-lite.ts`**: one YAML-subset lexer shared by `policy.ts` and `eslint.ts` (quotes, escapes, lists, comments), no new YAML dependency.

- **`scripts/bench-review-runtime.mjs`** (F6 3.1): reproducible review-runtime benchmark (Node ESM, stdlib + `dist/`, no new dependencies) that measures effective clones per run (1 shared-context vs 2 without), `get_review_pack` cold vs warm latency (clone vs already-cloned worktree, median over `--runs`), `validate_review` measured-call and median latencies (it is pure, no cache), N concurrent runs with distinct heads and with the same head (wall time, clones, sampled RSS), and the durable publication store (file bytes and mean cost per mutation for K ∈ {1, 10, 100, 1000}). The report is written locally outside the repo (default `~/.cache/tecolote/bench/`); `--out` inside a git checkout aborts with exit 2.
- **Scale benchmark: corpus mode, version comparison and 3.2 decision** (F6 3.2/3.3): the benchmark gains `--app-dir`, `--corpus`/`--corpus-source`/`--cases` (measures ms median, real `git clone` count via a git shim, peak RSS and byte-for-byte pack hash on offline portfolio PRs, supporting the v0.2.0 and 0.3.x pack APIs) and repeatable `--versions <label>=<path>` (spawns one process per build and reports per-case parity: `X de N casos idénticos`). The normal report adds a data-derived `## Lectura para 3.2` section (`decision32` in JSON); with N=4 there was no measured degradation (4 clones for 4 distinct heads, singleflight 1 clone, 0 errors, ~110 MB peak RSS), so no semaphore/queue/mirror-LRU controls were adopted.
- **`get_cached_review`** (21st tool): read-only lookup of the process validated-review cache by PR head (`owner`, `repo`, `head_sha`) — it only reads the PR head and the in-memory cache, never builds a pack. A hit returns `{status: "hit", schema_version, review, rendered, evidence, downgrades[, evidence_hash]}` and a miss is a normal result `{status: "miss", reason}` (never a tool error). `prompt_hash`/`model_id` are optional filters (a partial identity filters, never gets ignored); when both are omitted the latest cached key for that head is used. `force` yields a `force` miss without touching Gitea or the cache. The shared default cache now lives in `src/review/cache.ts` with source/head indexes (rebuilt from a pre-populated store) so the publication pipeline and the tool see the same entries.

### Changed

- **Retry by method**: `Client` retries `429` on any method (honoring `Retry-After`) but `5xx` only on reads (`GET`), never on `POST`/`PATCH` — an uncertain mutation is covered by `publish_validated_review`'s `unknown` state/reconciliation instead of a blind resend.
- **`validate_review` enforces pack health**: `validate_review` applies the acknowledgment rule
  whenever the pack is present (reconstructed or passed), and diagnostics after truncation are
  limited to the changed files that were kept.
- **`get_review_pack` / `tecolote-review-pack` accept `pack_version: "v2"`** (`--pack-version v2`)
  and return `source_hash` and `evidence_hash` instead of `pack_hash`: `source_hash` covers the
  source facts (changed files, specs requirements, policy with `source_sha256`, limits) and
  `evidence_hash` the observations (`ci`, specs evidence, coverage, diagnostics, truncation), so a
  CI transition moves only `evidence_hash`. Changed files carry `head_content_sha256` /
  `merge_base_content_sha256`. `symbols` stays out of both hashes and `v1` remains the default with
  its `pack_hash` frozen.
- **Review v2 (`schema_version: "2"`) rules**: omits `verdict` and `pack_hash`; evidence carries
  `side` (`old` verified against the merge-base blob); `blocker`/`important` findings with
  `origin: tool` or `policy` require the pack's `diagnostic_fingerprint`; `important` without valid
  evidence is downgraded to `nit`; evidence must anchor the finding path and range; findings
  outside the diff produce no inline comment. Inline comments group by `(path, side, start_line)`
  and `old` anchors via `old_line`; v1 output renders byte-identically.
- **v2 is wired end to end**: `validate_review` and `publish_validated_review` build the v2 pack for
  the PR head and pass the v2 context (merge base, diagnostics, expected `source_hash` and
  `evidence_hash`), so a `schema_version: "2"` review validates and publishes.
- **Review cache (v2)**: keyed by `source_hash` in v2 (was `pack_hash`); an `evidence_hash` change
  alone is still a hit; an entry of another `schema_version` is a miss with its reason.
- **`submit_review`** description opens with its low-level contract (no review gate, no Review JSON
  validation, no verdict) and points to `publish_validated_review`.
- The READMEs document the validated publication path (states, idempotency, `force`, cached reviews),
  the pack-health acknowledgment rule and the v4 evaluation baseline (`evals/eval-v4-2026-12-26.md`).

## [0.3.0] - 2026-12-21

### Changed (breaking)

- **`list_review_comments`** now returns a single envelope `{ comments: [...] }` (it used to return a
  bare array) and, without `review_id`, pages `GET /pulls/{n}/reviews` (50 per page, up to `MAX_PAGE`)
  and fetches each review's comments with bounded concurrency (at most 4 requests in flight). There is
  no cursor in or out; `MAX_PAGE` truncates silently.
- **`inline_comment` / `inline_suggestion`** report honest ids: `review_id`, `comment_id` (resolved
  with one follow-up read; `null` plus a `warning` when the comment cannot be matched unambiguously or
  the read fails — the review is already created, so no error is reported) and `id` as a deprecated
  alias of `review_id`. Still one POST.
- **`approve_pr` / `reject_pr`** report the Gitea review state verbatim (`APPROVED` /
  `REQUEST_CHANGES`).
- **`Client.listPRs`** takes a resolved `PaginationCursor` instead of an opaque cursor string;
  `list_prs` decodes the cursor once per call.
- **`ReviewPack`** drops the dead `generated_at` and `worktree_path` fields (they were never part of
  the canonical hash payload).
- **Tool registry**: one array of `ToolDefinition` replaces the two parallel structures, and the MCP
  adapter wraps every handler in `try/catch` so an unexpected throw becomes an `isError` tool result
  instead of a JSON-RPC failure.
- **`validate_review`** now validates against the real world: without `worktree_path` it
  reconstructs the head ReviewPack and checks the Review's `head_sha` and `pack_hash` against
  the real head and the reconstructed pack, so a Review built for another head or pack no longer
  validates (breaking); optional `expected_head_sha` / `expected_pack_hash` inputs fail on
  mismatch. With `worktree_path` the result is marked `assurance: "local_only"` and
  `publishable: false`, and identity options are ignored with a `warnings` entry. A PR missing
  its head/base shas is still reported as a tool error, and `prNumber` is passed to the
  worktree fallback.
- **`submit_review`** output is typed (`SubmitReviewPayload`); the README states that it is a
  low-level primitive that neither validates the review nor runs the deterministic gate.

### Fixed

- **Published tarball runs**: the MCP SDK subpath imports now carry their `.js` extension, so a plain
  `npm install -g tecolote` no longer fails with `ERR_MODULE_NOT_FOUND` (the repo's pnpm patch on the
  SDK does not travel inside the tarball).
- **Installed bins start**: `tecolote-mcp` and `tecolote-review-pack` detect the main module through
  symlinks (npm/pnpm install bins as links; previously the installed binaries exited silently).
- **`tecolote-review-pack`** ships its `#!/usr/bin/env node` shebang.

### Removed

- `bugs` field (the public mirror has issues disabled). `CHANGELOG.md` is now part of the tarball.

## [0.2.0] - 2026-12-16

### Added

- **Deterministic review pipeline**: canonical `ReviewPack` (`get_review_pack`), strict
  Review JSON validation with verified evidence (`validate_review`), fixed-section Markdown
  renderer and a pure verdict gate that only yields `comment` or `request_changes` — never
  `approve`, never merges.
- **`tecolote-review-pack` CLI** to build the frozen `ReviewPack` (diff facts, OpenSpec
  requirements, CI snapshot, repo policy, `pack_hash`).
- **Optional symbol insight** (`symbols: codegraph`): heuristic call graph built inside the
  isolated worktree, never a gate, never in your checkout, 25 s budget, excluded from
  `pack_hash`.
- **Analyzer adapters** with safe execution: built-in `tsc` and `ast-grep`, plus optional
  `knip`, `dependency-cruiser` and ESLint.
- **OpenSpec requirements** and **CI snapshot** (combined status + every check) as first-class
  pack sections.
- **Review status seal**: every rendered review ends with an SVG seal carrying the tecolote owl
  whose tone matches the verdict (`looks_good` green, `looks_good_with_notes` blue,
  `changes_required` red), pinned to the release tag assets with a `sealBaseUrl` /
  `TECOLOTE_SEAL_BASE_URL` override for self-hosted copies.
- **v3 eval harness** with calibrated prompt and thresholds for the deterministic reviewer.

### Changed

- **Short, fixed review body**: Resumen, Verificación, Hallazgos, Arquitectura / system design
  and No revisado. The OpenSpec requirements matrix is no longer rendered; requirements remain
  reviewer evidence in the pack.
- Reviews are bound to the expected head; evidence validation was tightened.
- **MCP handshake** announces `tecolote` with the package version read from `package.json`
  instead of hardcoded legacy name/version.
- README (English/Spanish) with the deterministic-flow sequence diagram and the review status
  seal (updated from the v3 review flow diagram).

### Fixed

- CodeGraph guard also handles pure renames / files without changed line ranges.
- Deterministic symbols-budget test (mocked `Date.now`).
- Pack hash is independent of symlink ordering.

## [0.1.0] - 2026-07-30

- Initial MCP server for Gitea pull request review: review-shaped tools, inline findings,
  threads, replies, pagination and typed errors.
