<p align="center">
  <img src="assets/logo.svg" alt="tecolote" width="560">
</p>

<p align="center">
  <b>The reviewer your Gitea never had.</b><br>
  Precise inline findings. Human always in the loop. Never merges.
</p>

<p align="center">
  <a href="https://github.com/ricardoglez/tecolote/actions/workflows/ci.yml"><img src="https://github.com/ricardoglez/tecolote/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white" alt="Node >= 22">
  <img src="https://img.shields.io/badge/MCP-stdio-5b5bd6" alt="MCP stdio">
  <img src="https://img.shields.io/badge/Gitea%20%2F%20Forgejo-self--hosted-609926?logo=gitea&logoColor=white" alt="Gitea / Forgejo">
  <img src="https://img.shields.io/badge/OpenSpec-native-8a5cf6" alt="OpenSpec-native">
</p>

<p align="center">English · <a href="README.es.md">Español</a></p>

**tecolote** is an [MCP](https://modelcontextprotocol.io) server that gives coding agents **hands to
review Gitea pull requests**: inline comments anchored to diff lines, review threads that can be
resolved, replies inside a thread, cursor pagination, and typed errors instead of raw HTTP noise.

It also ships a **deterministic review pipeline** — a canonical `ReviewPack`
(`get_review_pack` / `tecolote-review-pack`), strict Review JSON validation with verified evidence
(`validate_review`) and a pure verdict gate that never approves.

21 tools · 64 test files / 812 tests · OpenSpec-native · MIT · self-hosted · No SaaS, no telemetry.
Works against Gitea and Forgejo.

<details>
<summary><b>Contents</b></summary>

- [Why another MCP server for Gitea](#why-another-mcp-server-for-gitea)
- [Field notes: what 124 real PRs taught us](#field-notes-what-124-real-prs-taught-us)
- [The golden set: evaluating the reviewer with code](#the-golden-set-evaluating-the-reviewer-with-code)
- [OpenSpec-native](#openspec-native)
- [The repo reviewed itself: findings, plan, shipped changes](#the-repo-reviewed-itself-findings-plan-shipped-changes)
- [Requirements](#requirements) · [Install and run](#install-and-run) · [Tools](#tools)
- [CLI: `tecolote-review-pack`](#cli-tecolote-review-pack)
- [The part that matters: two kinds of comments](#the-part-that-matters-two-kinds-of-comments)
- [Token scopes](#token-scopes) · [Configuration](#configuration)
- [Deterministic review flow and evidence](#deterministic-review-flow-and-evidence)
- [Versioned packs and reviews (v2)](#versioned-packs-and-reviews-v2)
- [Validated publication](#validated-publication-publish_validated_review) · [Review status seal](#review-status-seal)
- [Limitations](#limitations) · [Architecture](#architecture) · [Development](#development) · [License](#license)

</details>

## Why another MCP server for Gitea

Most Gitea MCP servers expose hundreds of auto-generated CRUD tools. This one is deliberately small
and **review-shaped**: it models the difference between the two kinds of PR comments — a timeline
comment and a review comment anchored to a line — because that is exactly what agents get wrong.
Everything else (`list`, `get`, `create`, `update`) exists to support that flow.

- **Review-shaped tools** — verdicts with inline findings (`submit_review`), anchored replies, and
  resolvable threads.
- **Comment semantics done right** — a timeline comment is not a review comment, and the server
  makes the difference explicit and enforceable.
- **CI at a glance** — `get_commit_status` returns the combined status plus every check
  (`context`, `status`, `description`, `target_url`).
- **Deterministic reviews** — a canonical `ReviewPack` (diff facts, OpenSpec requirements, CI
  snapshot, repo policy), a Review JSON validator with verified evidence, a fixed-section Markdown
  renderer and a pure verdict gate that never approves or merges.
- **Optional symbol insight** — `symbols: codegraph` builds a heuristic call graph inside the
  isolated worktree (never a gate, never in your checkout).
- **Human in control** — tecolote never merges; approve, request changes and comment are tools for
  *your* agent, and the merge decision stays with you.
- **Quiet by default** — stdio transport, two environment variables, no telemetry.

## Field notes: what 124 real PRs taught us

tecolote was beta-tested on the author's own portfolio repo — **124 PRs (121 merged)** reviewed by
the agent through the MCP — and the history is analyzed offline, deterministically, by
`evals/extract_portfolio_corpus.py` + `evals/analyze_portfolio_feedback.py` (results in
`evals/portfolio/feedback.json`; the golden set lives in `evals/golden-prs.yaml` and is detailed
[below](#the-golden-set-evaluating-the-reviewer-with-code)).

**What the data says about AI code review**

- **66 PRs, 119 reviews, 134 findings**: 83 `nit`, 49 `important`, 2 `blocker`.
  **62% of findings are nits** — they must stay out of the merge gate. tecolote's gate only ever
  returns `looks_good` / `looks_good_with_notes` / `changes_required`, and never approves.
- **47% of findings are in documentation/specs**, not in code lines (`openspec/` 44, `docs/` 12,
  other `.md` 7; vs `apps/` 67, `scripts/` 6). A reviewer that only looks at source diffs misses
  the contract/spec drift that actually confuses teams — and much of that drift was about keeping
  specs consistent (see [OpenSpec-native](#openspec-native)).
- **Follow-up works when findings are addressable**: 61 findings were resolved across
  consecutive rounds vs 17 persistent (**78% resolved**; the 17 include 5 `important` and 12
  `nit`). Keeping stable `F-n` ids is what makes round-to-round tracking possible.
- **Request changes does not become a deadlock**: 5 reviews returned `changes_required` (across
  4 PRs); all 4 PRs merged after 1–4 re-review rounds (median 2 rounds to merge, median 0.2 h
  review→merge).
  23 PRs were merged with findings still open in their last review — mostly nits.
- **Structured beats prose**: before the v3 protocol (seal, gate, typed Review JSON) reviews
  averaged 0.98 findings/review and 16 structured findings; under v3 it is 1.24 findings/review
  and 45 structured findings (52 pre-seal reviews vs 67 v3 reviews). Structure makes localization
  and evidence measurable instead of a matter of opinion.

**How this differs from typical AI code-review bots**

- **Self-hosted and quiet** — an MCP server + CLI for Gitea/Forgejo; no SaaS, no telemetry, no
  code leaving your instance, and comments land as anchored diff threads your agent can resolve
  or answer.
- **Deterministic guardrails around the model** — the LLM proposes, code enforces. Each review is
  validated against a canonical `ReviewPack` (hashes of source, evidence, CI and policy), every
  `blocker`/`important` finding must carry a quote verified line-by-line against the snapshot
  (`content_sha256`), and unverifiable evidence is rejected or downgraded before publishing. No
  hallucinated line numbers slipping through.
- **Never approves, never merges** — the event ceiling is `comment` / `request_changes`; the merge
  decision stays human. The gate is pure functions, not another LLM call.
- **Pack health is explicit** — CI failure/unavailable, missing specs, invalid policy, degraded
  analyzers and truncated packs become health facts that the review must acknowledge; a review
  can no longer say "looks good" while silently ignoring them.
- **Measured with code instead of an LLM judge** — public benchmarks such as AACR-Bench (and
  whole-product reviewers like open-code-review) score with an LLM judge and human-labeled
  datasets. tecolote's feedback loop freezes its own PR history, replays it offline with a
  deterministic judge, and is reproducible without network or model calls.
- **Evidence over vibes** — findings carry `origin` (`agent`, `ci`, `spec`, `policy`, `tool`),
  stable ids, severity and quote hashes, so "was this fixed in the next round?" is a query, not an
  argument.

## The golden set: evaluating the reviewer with code

Review quality is measured by a deterministic harness, not by another LLM's opinion.
`evals/golden-prs.yaml` (v1) freezes **13 cases**:

- **5 real PRs** — pinned by `base_sha` and `head_sha`, so a re-run never depends on the live PR
  state. Expected verdict, event and findings come from the stored proposals; two of them carry a
  blocking spec contradiction.
- **8 mutant cases** — seeded defect patches applied on top of tecolote itself (`evals/mutants/`),
  from a new `any` or a dead export (`nit`) to a missing input validation, a silent resolve
  failure, a secret in the log or an event-contract violation (`blocker`). Each mutant is
  materialized in a temporary snapshot.

The **8 mutant cases** are pinned to `base_sha` `3eadf6e9…`, the frozen 0.3.0 public snapshot commit:
an orphan root prepared for the public mirror (the root of branch `espejo-publico-v0.3.0` in the
maintainer's Gitea origin, so any clone of that origin contains it). It is **not** the root of this
repository's Git history and it is not published to the GitHub mirror yet, so until the mirror is
pushed the mutant subset runs from a clone that contains that commit. `evals/golden-prs.yaml` keeps
two identities apart: `repo` (the public slug passed to the pack, prompt and report) and
`local_repo` (the clone directory name searched under `--repo-root`, defaulting to the last segment
of `repo`). The 5 real-case snapshots live in the maintainer's private Gitea history — their
`local_repo` values are `tecolote`, `workspace-map` and `lora-bridge` — so outside
contributors can re-run the mutant subset with their own reviewer command. This repository publishes
the case list, the harness, the stored results and the reports.

Each case runs **k = 3** times → **39 runs per evaluation**. The reviewer runs offline — no Gitea,
no CI, no publishing — reads the frozen ReviewPack, and every Review JSON goes through the real
`validateReview` against the snapshot. Scoring is Python code (`evals/eval-review.py`,
`evals/eval_tools.mjs`): **deterministic judge, zero model calls**. Since v4 every review must also
acknowledge the pack's `ci: unavailable` fact; those acknowledgment findings are counted separately
and do not move the verdict.

Measured: verdict and event stability across the k runs, expected verdict/event accuracy, blocker
recall, evidence validity (every quoted line exists in the snapshot), false positives per run,
parse errors, schema validity, acknowledgment findings per run, latency and tokens.

| Metric | baseline (pre-v3, 2026-12-15) | v3 (2026-12-16) | v4 (2026-12-26) |
|---|---|---|---|
| verdict stability | 69.2% | 100% | 100% |
| event stability | 92.3% | 100% | 100% |
| expected verdict accuracy | 69.2% | 92.3% | 92.3% |
| expected event accuracy | 87.2% | 100% | 100% |
| blocker recall | 83.3% | 100% | 100% |
| evidence validity | 99.6% | 100% | 100% |
| false positives / run | 1.03 | 0.77 | 0.90 |
| mean latency | 111.7 s | 140.7 s | 59.5 s |

The set discriminates: the protocol change (typed Review JSON, evidence verification, gate, seal)
is what moved stability from 69.2% to 100% and blocker recall from 83.3% to 100%. The only v4
verdict miss (`tecolote-31-readme-logo-initial`, modal `looks_good` vs expected
`looks_good_with_notes`, 0 false positives) was already there in v3, and v4 ran 39/39 valid
reviews with 0 parse errors (`evals/eval-v4-2026-12-26.md`).

Run it:

```bash
# full set — needs a clone named after each case's local_repo inside <clones-dir>
python3 evals/eval-review.py --cases evals/golden-prs.yaml --k 3 \
  --repo-root <clones-dir> --profile <hermes-profile> \
  --report out.md --out-results results.json
# --reviewer-cmd '<cmd> {prompt_file} {snapshot_dir} {diff_file} {case_id} {repo}' plugs any reviewer;
# without --profile / --reviewer-cmd the harness falls back to defaults.reviewer_profile in the YAML
# re-render a report from stored results without re-running the reviewer: --from-results results.json

# mutant subset only — needs a clone that contains commit 3eadf6e (local_repo: tecolote)
python3 evals/eval-review.py --k 1 --repo-root <clones-dir> \
  --only mutant-01-any-type,mutant-02-missing-input-validation,mutant-03-silent-resolve-failure,mutant-04-secret-in-log,mutant-05-comment-event-approves,mutant-06-inline-type,mutant-07-unused-export,mutant-08-hardcoded-url \
  --reviewer-cmd '<your reviewer command> {prompt_file} {snapshot_dir} {diff_file} {case_id} {repo}'
```

Local layout: `<clones-dir>/tecolote` (a clone of this repository that includes the
`espejo-publico-v0.3.0` branch) covers the 8 mutants and the 3 real cases from this repository;
`workspace-map` and `lora-bridge` are the maintainer's private snapshots for the other 2 real cases.
Adjust `local_repo` in `evals/golden-prs.yaml` if your directories are named differently.

## OpenSpec-native

When the reviewed repository has `openspec/`, specs stop being decoration and become part of the
frozen facts:

- **Requirements in the pack.** `get_review_pack` reads the master specs
  (`openspec/specs/*/spec.md`) and the active change deltas
  (`openspec/changes/*/specs/*/spec.md`, `archive/` excluded), parses every
  `### Requirement:` with its line anchor, and runs the `openspec` CLI (`validate` and `list`)
  against the frozen head worktree. The CLI is resolved from `TECOLOTE_OPENSPEC_BIN`, the inherited
  `PATH` and the standard pnpm/npm global bin directories — never from the reviewed repo's
  `node_modules/.bin`. A missing CLI yields `specs.status: unavailable` with a reason and the pack
  stays valid.
- **Spec health is a gate fact.** `specs.failed` is `blocking`: the review must carry a
  `blocker` or `important` finding with `origin: spec`. `specs.unavailable` is `attention`: a `nit`
  with `origin: spec` acknowledges it. A review cannot say "looks good" while silently ignoring a
  broken spec.
- **Spec drift is where the value is.** 47% of the 134 findings from the 124-PR study landed in
  documentation/specs (63 of 134; `openspec/` alone accounts for 44). Many of those findings were
  about **keeping specs consistent**: an internal contradiction in a spec or delta
  (`spec-internal-contradiction`, `spec-replay-contract-contradiction` — both `blocker` in the
  golden set), a premature decision written into a spec, an `out-of-scope-mismatch` between
  proposal and scope, or a wrong evidence count in `tasks.md`. A reviewer that only reads the code
  diff never sees the change proposal contradicting the master spec.
- **Dogfooding the same method.** This repo runs on OpenSpec: 10 capability specs, 19 archived
  changes, and CI fails on `openspec validate --all --strict` (pinned
  `@fission-ai/openspec@1.14.3`). Every tool and every phase of the architecture refactor (F0–F6)
  landed as an OpenSpec change with TDD tasks; findings cite specs as `path:line` with
  `origin: spec`.

## The repo reviewed itself: findings, plan, shipped changes

The audit trail of that refactor is in the shipped changes (the full dossier — raw reviews,
consolidated findings and integration plan — is kept in the author's local archive, outside this
repository):

- **Two independent reviews, same brief.** `glm-5.3` and `kimi-k3.1-pro` (OpenCode Go) reviewed
  a frozen `main` snapshot (2026-12-18) in a read-only sandbox — the agent had write/shell/web
  explicitly denied
  and reported only to stdout — across 9 dimensions with `file:line` findings. Their consolidated
  dossier deduplicates them: **19 findings (ARQ-1..ARQ-19)**, **10 prioritized
  proposals** with impact/effort/risk, an explicit **"what's good / don't break"** list, 7 claims
  hand-verified against the code (all true) and an explicit "not reviewed" list; model comparisons
  record where the two models agreed and diverged, and the integration plan turns the union into
  phases F0–F6 as OpenSpec changes.
- **The findings were shipped, not filed.** F0–F6 landed as seven archived OpenSpec changes
  (`reconcile-review-contracts`, `close-review-validation`, `version-review-evidence`,
  `expose-validated-publication`, `gate-review-health`, `unify-review-runtime`,
  `scale-review-runtime`: durable publication store, `get_cached_review`, scale). What
  exists today is the result: `publish_validated_review` (ARQ-1 — *never approve* is no longer a
  convention but the only validated publication path), remote head/pack identity and `local_only`
  results (ARQ-2), v2 `source_hash`/`evidence_hash` and `get_review_evidence` (ARQ-3/6), pack health
  with acknowledgment (ARQ-4), honest ids in the deprecated inline tools (ARQ-5), retry by method,
  a shared runtime and `yaml-lite` (ARQ-8/11/15).
- **What we deliberately don't break** (from that review): the pure `gate`/`validate`/`render`
  triad; the isolated worktree with cleanup in `finally` and the token passed via
  `http.extraHeader` — never in a URL or `.git/config`; degradation always with a reason
  (`unavailable`/`timed_out`/`parse_failed`/`invalid`); an analyzer runner without a shell,
  process-group `SIGKILL`, sanitized offline env; canonical UTF-16 ordering (no locale) in hashes,
  truncation, dedupe and render; Gitea 28.4 quirks documented in code.

The same loop reviews this repo's own PRs: the field notes above and the refactor phases went
through tecolote reviews before merging.

## Requirements

- Node.js >= 22
- pnpm (only when running from source)
- A Gitea (or Forgejo) instance and an access token

## Install and run

### From source

```bash
git clone https://github.com/ricardoglez/tecolote.git
cd tecolote
pnpm install
pnpm build

GITEA_BASE_URL=https://gitea.example.com \
GITEA_TOKEN=your_token \
node dist/index.js
```

### From npm

```bash
npm install -g tecolote
tecolote-mcp          # MCP server (stdio)
```

The package also installs the `tecolote-review-pack` CLI (see [CLI](#cli-tecolote-review-pack)).

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "gitea": {
      "command": "node",
      "args": ["/absolute/path/to/tecolote/dist/index.js"],
      "env": {
        "GITEA_BASE_URL": "https://gitea.example.com",
        "GITEA_TOKEN": "your_token"
      }
    }
  }
}
```

### Hermes Agent

```yaml
mcp_servers:
  gitea:
    command: node
    args: [/absolute/path/to/tecolote/dist/index.js]
    env:
      GITEA_BASE_URL: https://gitea.example.com
      GITEA_TOKEN: ${GITEA_TOKEN}
    timeout: 120
```

### MCP Inspector

```bash
GITEA_BASE_URL=https://gitea.example.com \
GITEA_TOKEN=your_token \
pnpm dlx @modelcontextprotocol/inspector node dist/index.js
```

## Tools

| Tool | What it does |
|---|---|
| `list_prs` | List PRs, filtered by state, with cursor pagination |
| `get_pr` | Full details of one PR |
| `get_pr_diff` | Unified diff of a PR |
| `get_commit_status` | Combined CI status of a commit ref: state, count and each check's context/status/description/target_url |
| `get_review_pack` | Build a deterministic ReviewPack JSON for a PR (head worktree, canonical diff facts, specs/CI/policy sections, `pack_hash`; with `pack_version: "v2"` it returns `source_hash` and `evidence_hash` instead) |
| `get_review_evidence` | Read the exact lines of the PR snapshot for bounded ranges (`path`, `line`, optional `end_line` and `side` `new`/`old`) with the snapshot identity (`head_sha`, `merge_base`, `source_hash`) — read-only |
| `get_cached_review` | Read-only lookup of the validated review cache of this process by PR head (only reads the PR head and the in-memory cache — never builds a pack): hit returns the validated review with its rendered Markdown, evidence and downgrades; miss is a normal result (`status: "miss"`, with a reason). Never publishes, comments or calls an LLM |
| `validate_review` | Validate a Review JSON against the deterministic schema, head evidence and (remote mode) the real head and pack identity (`pack_hash` in v1, `source_hash` + `evidence_hash` in v2); return the computed verdict/event (read-only). `worktree_path` results are `local_only` and not publishable (see *Versioned packs and reviews*) |
| `publish_validated_review` | Validated, idempotent publication of a Review JSON (v1/v2): builds the pack at the PR head, validates the Review, computes the gate verdict/event, renders and posts the review. Never approves (see *Validated publication*) |
| `create_pr` | Open a new PR |
| `update_pr` | Edit title, body or state of an existing PR |
| `submit_review` | Submit a review: `approve` / `request_changes` / `comment`, with inline comments |
| `approve_pr` | Approve a PR (wrapper over `submit_review`) |
| `reject_pr` | Request changes with a message (wrapper over `submit_review`) |
| `comment_pr` | Comment on the PR timeline |
| `list_review_comments` | List the review threads of a PR (id, author, line, resolved) |
| `reply_comment` | Reply inside an existing review thread, anchored to the same line |
| `resolve_comment` | Resolve a review thread anchored to a line |
| `unresolve_comment` | Reopen a resolved review thread |
| `inline_comment` | _[DEPRECATED]_ use `submit_review` with `comments[]` |
| `inline_suggestion` | _[DEPRECATED]_ use `submit_review` with `comments[]` |

## CLI: `tecolote-review-pack`

The same deterministic pack as `get_review_pack`, without an MCP client (useful for scripts,
review bots and CI):

```bash
GITEA_BASE_URL=https://gitea.example.com GITEA_TOKEN=your_token \
tecolote-review-pack --owner octo --repo app --number 42 [--head-sha <sha>] [--run-checks]
```

It prints the ReviewPack JSON to stdout. `--head-sha` validates the expected head (fails if the PR
moved); `--run-checks` is opt-in and executes the analyzers/`checks[]` configured in `.tecolote.yaml`
inside the isolated worktree — without it, only git facts, OpenSpec, CI snapshot and policy are
read, plus the optional symbol provider. When analyzers run, one that is unavailable, times out or
prints output that cannot be parsed is recorded in `coverage` as `unavailable`/`timed_out`/
`parse_failed` (never as a clean run), and diagnostics are limited to the changed files kept after
truncation. Also available as `pnpm review-pack -- …` from a checkout.

When the reviewed repository has `openspec/`, tecolote resolves the `openspec` CLI automatically:
it checks `TECOLOTE_OPENSPEC_BIN`, the inherited `PATH` and the standard pnpm/npm global bin
directories (only those that exist). It deliberately does not execute a `node_modules/.bin`
binary from the reviewed worktree. No extra service configuration is needed; if the CLI is still
missing, the pack records `specs.status: unavailable` and continues.

## The part that matters: two kinds of comments

A PR receives two kinds of comments and **they are not interchangeable**: one lives on the PR
timeline, the other is anchored to a line of the diff. Only the second one has state (`resolved`) and
can be closed.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/review-flow-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/review-flow-light.svg">
    <img src="assets/review-flow-light.svg" width="920" alt="Sequence diagram of the tecolote review flow (v3): the coding agent calls get_review_pack to freeze a ReviewPack (head worktree, OpenSpec specs, CI, policy, pack_hash) and validate_review to verify evidence and compute the verdict/event (comment or request_changes, never approve); submit_review posts inline findings to POST /pulls/{n}/reviews and they stay open, resolvable threads (resolver: null); comment_pr posts a whole-PR note to POST /issues/{n}/comments (timeline, no resolver); after the PR author pushes fixes, the agent checks get_commit_status for the new head, lists the threads, replies inside the same thread and resolves or reopens it (resolve_comment / unresolve_comment).">
  </picture>
</p>

<p align="center"><i>Freeze the ReviewPack, validate the Review JSON, then publish (never approve): anchored comments live in the diff and can be resolved; timeline comments cannot.</i></p>

### Which tool for which comment

| | `comment_pr` | `submit_review` with `comments[]` |
|---|---|---|
| Endpoint | `POST /issues/{n}/comments` | `POST /pulls/{n}/reviews` |
| Anchored to | the whole PR | `path` + `line` of the diff |
| Returns | issue comment (`issue_url`) | review comment (`pull_request_review_id`, `diff_hunk`) |
| Resolvable? | **no**: the `resolver` field does not exist | **yes**: `resolver` stays `null` until closed |
| Use it for | summary, question, general note | code observation, suggestion |

Short rule: if the comment refers to a line, it goes through `submit_review`; if it is about the PR
as a whole, through `comment_pr`.

### Resolving and reopening threads

A thread's state lives in the comment's `resolver` field and is changed by two endpoints:

```text
POST /repos/{owner}/{repo}/pulls/comments/{id}/resolve      → tool `resolve_comment`
POST /repos/{owner}/{repo}/pulls/comments/{id}/unresolve    → tool `unresolve_comment`
GET  /repos/{owner}/{repo}/pulls/{index}/reviews/{id}/comments
```

Both tools take `owner`, `repo` and `comment_id`, and return `{ comment_id, resolved }`. If
`comment_id` belongs to a timeline comment (`comment_pr`), Gitea answers 404 and the tool reports it
as not found — there is no thread to close.

### Replying inside a thread

A reply stays in the thread: same file, same line, visible in the diff. It is **not** a new review
and not a timeline comment.

```text
GET  /repos/{owner}/{repo}/pulls/{index}/reviews                      → tool `list_review_comments`
GET  /repos/{owner}/{repo}/pulls/{index}/reviews/{id}/comments       → tool `list_review_comments` (review_id)
POST /repos/{owner}/{repo}/pulls/{index}/comments/{id}/replies       → tool `reply_comment`
```

`list_review_comments` returns the envelope `{ comments: [{ id, review_id, path, line, author, resolved, created_at, body, url }] }`
(one `{ comments }` object per call, combining every review of the PR); `reply_comment` takes `owner`, `repo`, `number`, `comment_id`, `body` and returns the
created comment (`{ id, path, line, created_at, url }`).

> A reply is listed as its own entry: Gitea does not expose the parent comment id, so the link is
> `(review_id, path, line)`. Take `resolved` from the **first** comment of the group — `resolver`
> lives only there, which is also the one you resolve.

> `line` is the comment's `position` (new side of the diff) and is `null` when the comment is
> outdated or when Gitea could not anchor it (`position: 0`).

> **Fixed:** `submit_review` used to send `new_line_num` / `old_line_num` — fields Gitea never had.
> Until 1.27 that was silently ignored (the thread landed at `position: 0`, top of the diff);
> **28.4.0 rejects it with a 422**. The payload now carries `new_position` / `old_position`, and a
> comment with neither `line` nor `old_line` fails the input schema instead of a server round trip.

> **The 405 trap:** the reply does **not** live under `reviews`.
> `POST /pulls/{index}/reviews/{id}/comments` only accepts `GET` (405 on POST); the endpoint is
> `/pulls/{index}/comments/{id}/replies` and answers 201. There is also no
> `GET /pulls/{index}/comments` (Gitea 1.27 answers `not found`): threads are listed through
> `/pulls/{index}/reviews` and then `/pulls/{index}/reviews/{id}/comments`.

## Token scopes

Create the token in **Settings → Applications** of your Gitea instance. Scopes are not a detail:
Gitea answers **403** when one is missing, and its message (`required=[write:issue]`) is easy to
confuse with a bad token.

| What you want to do | Scope needed |
|---|---|
| Read repos, PRs and diffs | `read:repository` |
| Create PRs, submit reviews, resolve threads | `write:repository` |
| Comment on the PR timeline (`comment_pr`) | `issue` |
| Read your user | `read:user` |

Two rules learned the hard way:

- **PR timeline comments are issues.** `comment_pr` hits `POST /issues/{n}/comments`, so a token
  with only `repository` scopes can read everything and still fail to comment. If `comment_pr`
  returns an authentication error while `get_pr` works, the token is fine — it is missing `issue`.
- **A private repo is invisible until the token's user is a collaborator.** Gitea reports
  `Repository not found`, not a permission error, which reads like a wrong URL.
- **`publish_validated_review` needs `read:user`.** The validated publication path resolves the
  publisher identity with `GET /user` (the gate compares it with the PR author); a token without
  `read:user` fails with a 403 before anything is published.

Store the token in your environment or a secret manager, never in the MCP config file itself.

## Configuration

| Variable | Description |
|---|---|
| `GITEA_BASE_URL` | Base URL of your instance, e.g. `https://gitea.example.com` |
| `GITEA_TOKEN` | Personal access token |
| `TECOLOTE_OPENSPEC_BIN` | Optional absolute path to the `openspec` CLI; overrides automatic resolution |
| `TECOLOTE_PUBLICATION_STORE` | Optional path to a JSON file making the publication state store durable across restarts (a recovered `submitting` entry is reconciled by marker before any POST; a corrupt file fails closed; concurrent processes sharing the file merge per key on each read/write, without an OS-level lock; the file is not pruned — delete it while the server is stopped to reset it) |

### ReviewPack policy (`.tecolote.yaml`)

The `get_review_pack` tool/CLI reads an optional `.tecolote.yaml` v1. Its built-in parser supports
mappings, sequences, flow collections (`[a, b]`, `{k: v}`) and single-line scalars (quoted or
plain). Block scalars (`|`/`>`) and other YAML features outside that subset are rejected
explicitly with `policy.status: invalid` and a parser error; use a single-line command string in
`checks[].run`.

```yaml
version: 1
symbols: none          # none (default) | codegraph (optional heuristic provider)
checks:                # executed inside the isolated head worktree only with run_checks: true
  - id: typecheck
    run: pnpm typecheck
    timeout_seconds: 120
    changed_lines_only: true
rules: []              # repo conventions (strings); surfaced in pack.policy.rules
limits:
  max_files: 80
  max_diff_lines: 3000
```

- Allowed top-level keys are `version`, `symbols`, `checks`, `rules`, `limits`; anything else is
  `policy.status: invalid` (the pack stays valid and usable).
- `run_checks` (MCP input / CLI `--run-checks`) defaults to **false**: analyzers and `checks[]`
  never run unless explicitly opted in. Commands run without a shell, with timeouts, a sanitized
  offline environment, and never install packages or write to the caller's checkout.
- `symbols: codegraph` is optional, heuristic and never a gate (`provider: "codegraph"`, fixed
  `confidence: 0.6`). With no changeable paths — every changed file is deleted, binary or has no
  changed new-side lines (e.g. a pure rename) — the section returns `status: ok` with empty lists
  and `codegraph` is not invoked. When there are changeable paths and
  the isolated worktree has no `.codegraph/` at the reviewed head, the pack builds the index
  **inside that worktree** with `codegraph init` (never in your checkout), bounded by a total 25 s
  section budget for init + `query`/`affected` + `callers`/`callees`. A missing
  `codegraph` binary, a failed init, a still-missing index or an exhausted budget yields
  `symbols.status: unavailable` with the reason and the pack stays valid. Output is heuristic
  tree-sitter/call-graph data (no type-checking; C/C++ macros are not symbols), relation entries of
  kind `file`/`import` are filtered out, and `symbols` is **excluded from `pack_hash`**.
- `checks[].changed_lines_only: true` restricts analyzer diagnostics to changed lines; CI remains
  the source of truth for test results (the pack does not run the repo's tests).

## Deterministic review flow and evidence

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/deterministic-flow-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/deterministic-flow-light.svg">
    <img src="assets/deterministic-flow-light.svg" width="920" alt="Sequence diagram of the tecolote deterministic review flow (v3): the coding agent calls get_review_pack / tecolote-review-pack, which freezes an isolated head worktree, diff facts, CI snapshot, repo policy and OpenSpec specs into a ReviewPack with a deterministic pack_hash (analyzers opt-in; symbols excluded from the hash). The reviewer sends a Review JSON to validate_review, where every finding cites path:line, quote and content_sha256 bound to head_sha and pack_hash; the validator checks quotes and hashes against the frozen head, downgrades unverifiable agent blockers to important, and the pure gate derives verdict and event — blocker → changes_required/request_changes, important → looks_good_with_notes/comment, nit or none → looks_good/comment — never approve. submit_review posts to POST /pulls/{n}/reviews with fixed sections in canonical order, inline comments only for blocker/important and a status seal at the end (green looks_good, blue looks_good_with_notes, red changes_required); the same Review JSON renders byte-identical Markdown, and a push of fixes starts a new head with a new pack_hash.">
  </picture>
</p>

<p align="center"><i>Deterministic flow: frozen facts (pack_hash) → evidence-bound Review JSON verified against the head → pure verdict gate that never approves → fixed-order render with a status seal (green looks_good · blue looks_good_with_notes · red changes_required).</i></p>

1. **Frozen facts.** `get_review_pack` (or `tecolote-review-pack`) builds a ReviewPack from an
   isolated worktree at the PR head: canonical `changed_files` diff/hunks, OpenSpec
   `specs` (validation/list), `ci` snapshot, `policy`, `coverage`/`diagnostics` (only when
   opted in), optional `symbols`, and a deterministic `pack_hash`. The heuristic
   `symbols` section is excluded from the hash.
2. **Review JSON v1.** The reviewer turns those facts into a strict Review JSON:
   `schema_version: "1"`, `head_sha`, `pack_hash`, `findings[]` (`severity` blocker/important/nit,
   `category`, `origin` agent/tool/policy/spec/ci, `path`, `start_line`, `summary`, and
   `evidence[]` entries with `path`, `line`, `quote` and `content_sha256` of the complete head
   file), plus `verdict`, `prompt_hash`, `model`, `summary`, `verification`, `architecture` and
   `no_revisado`.
3. **Validation (`validate_review`, read-only).** Checks the schema, verifies every evidence
   `quote` against the cited line(s) and every `content_sha256` against the head file, downgrades
   agent-origin blockers without valid evidence to `important`, rejects tool-backed blockers
   (`tool`/`policy`/`spec`/`ci`) without `rule_id` plus verified evidence, requires the Review to
   acknowledge every `attention|blocking` pack-health fact (`computePackHealth`: CI failure/pending/
   no_checks/unavailable, specs failed/unavailable, invalid policy, degraded analyzers, truncated diff) with a
   finding of that fact's `origin` (any severity for `attention`, `blocker|important` for
   `blocking`; a missing acknowledgment fails validation with `health_unacknowledged:<fact.id>`, and
   `health.relax:<fact.id>` in `policy.rules` relaxes only `attention` facts), and computes the final
   verdict/event through the pure gate: a blocker yields `changes_required` +
   `request_changes` unless the author is the publishing bot (`comment`), notes yield
   `looks_good_with_notes` + `comment`, nits-only yields `looks_good` + `comment`. It never
   produces `approve`. **Identity:** without `worktree_path` the tool reconstructs the head
   ReviewPack in the same isolated worktree and checks the Review's `head_sha` and `pack_hash`
   against the real head and the reconstructed pack; optional `expected_head_sha` /
   `expected_pack_hash` inputs fail on mismatch. A Review built for another head does not
   validate. With `worktree_path` it never touches the network and the result is marked
   `assurance: "local_only"`, `publishable: false` (identity options are ignored with a `warnings`
   entry).
4. **Deterministic rendering and cache.** The renderer emits the Markdown review body with fixed
   sections in a fixed order — Resumen, Verificación, Hallazgos, Arquitectura / system design, No
   revisado — plus non-overlapping inline comments (blockers/important only) with canonical
   ordering; the same validated review produces the same output. Requirements stay in the pack as
   reviewer evidence (summarized in Verificación), not as a requirements-matrix section in the
   body. After the last section the body ends with a **review status seal** (see below). The
   review cache key is `(owner, repo, head_sha, pack_hash, prompt_hash, model_id)`: a hit returns
   the identical validated review/rendered output without an LLM call.
5. **Human stays in control.** The agent submits the rendered markdown through `submit_review` —
   a low-level primitive that only posts the review and does not validate it or run the
   deterministic gate (that is `validate_review` + the pipeline); approving and merging remain
   human decisions.

### Versioned packs and reviews (v2)

`v1` stays the default and its `pack_hash` stays frozen. `v2` is opt-in so that what the change
*is* and what was *observed* are versioned separately:

- **Pack v2.** `get_review_pack` with `pack_version: "v2"` (CLI: `--pack-version v2`) returns
  `source_hash` and `evidence_hash` instead of `pack_hash`. `source_hash` covers the source facts
  (version, repo, PR number, base/head/merge-base, changed files, specs requirements, policy with
  `source_sha256`, limits); `evidence_hash` covers the observations (`source_hash`, `ci`,
  `specs.status/validation/list`, `coverage` incl. analyzers, `diagnostics`, truncation). A CI
  transition (`pending` → `success`) therefore moves only `evidence_hash`. Each changed file
  carries `head_content_sha256` and `merge_base_content_sha256` (`null` on a side with no file
  blob: deleted files, gitlinks, trees), and `policy.source_sha256` is the SHA-256 of the raw
  `.tecolote.yaml`. `symbols` is excluded from both hashes.
- **Review v2.** `schema_version: "2"` omits `verdict` and `pack_hash` and declares `source_hash`
  and `evidence_hash` instead; the gate computes the verdict. Evidence entries carry an explicit
  `side` (`new` or `old`): `old` evidence is verified against the merge-base blob, `new` against
  the head. A `blocker`/`important` finding with `origin: tool` or `policy` must carry the
  `diagnostic_fingerprint` of a pack diagnostic with the same `tool`, `rule_id`, `path` and `line`.
  Evidence rules are stricter than v1: an `important` finding without valid evidence is downgraded
  to `nit`; at least one valid evidence entry must anchor the finding's `path` and its
  `start_line..end_line` range; and a finding that points outside the diff produces no inline
  comment (it stays in the body). Inline comments are grouped by `(path, side, start_line)`: two
  blockers on the same line of the same side become one comment carrying both bodies in canonical
  order, while `old` and `new` on the same line never collide (`old` anchors via `old_line`). A v1
  review renders byte-identically to before.
- **Reading the snapshot (`get_review_evidence`).** To cite lines without guessing, ask for up to
  50 bounded requests (`path`, `line`, optional `end_line` and `side`), optionally pinned with
  `expected_head_sha` / `expected_source_hash`. Each entry returns the quoted lines, the
  `content_sha256` of the file on that side and the snapshot identity (`head_sha`, `merge_base`,
  `source_hash`). Ranges longer than 400 lines and absolute or `..` paths are rejected. The tool is
  read-only and never reads the caller checkout.
- **Current wiring.** `validate_review` and `publish_validated_review` accept both schemas: a
  `schema_version: "2"` review is validated against the v2 pack built for the same head
  (`source_hash`, `evidence_hash`, merge-base and diagnostics), and published through the
  validated path (see *Validated publication*). v1 reviews keep their `pack_hash` identity and
  render byte-identically.

### Validated publication (`publish_validated_review`)

`publish_validated_review` is the validated, idempotent publication path for a Review JSON (v1 or
v2) that went through `validate_review`. In one call it:

1. Builds the ReviewPack for the PR head in an isolated worktree (`pack_hash` in v1; `source_hash`
   and `evidence_hash` in v2) and checks the Review's identity against it.
2. Validates schema, evidence and context and runs the pure gate to derive the verdict and event
   (`request_changes` or `comment` — **it never approves**).
3. Renders the Markdown with the deterministic renderer and posts it to
   `POST /pulls/{n}/reviews`.

The input cannot carry `event`, `commit_id`, `worktree_path` or `publisher`: the event comes from
the gate and the publisher identity is resolved from the token via `GET /user` (the token needs
the `read:user` scope).

`status` in the payload:

- `submitted` — a new review was posted (`review_id` included).
- `already_published` — the same publication key (owner, repo, head sha, source/evidence identity,
  canonical Review, gate version, rendered body) is stored already; returns the original
  `review_id` and does not post again.
- `unknown` — the POST hit a 5xx or timeout: the review may or may not exist and the call is **not
  retried automatically**. The next call reconciles against the PR review bodies (every published
  body ends with an HTML marker `<!-- tecolote-review:<key> -->`).
- `stale_head` — the PR head moved since the pack was built; nothing is published.

`force: true` skips the stored entry and reconciliation and publishes a new review even if one
already exists. `run_checks: true` runs the policy analyzers inside the head worktree.

**Cached validated reviews.** When the Review carries `prompt_hash` and `model`, a validated
review is reused for the same `(owner, repo, head_sha, source_hash or pack_hash, prompt_hash,
model_id)` without revalidating evidence or calling the LLM. If only the evidence/CI changed (a
different `evidence_hash` in v2), the cached review is re-rendered with the current pack and
`reasons` reports `evidence_changed`: its *Verificación* prose stays frozen with the source
identity, so use `force` to regenerate it.

### Review status seal

Every rendered review closes with a seal carrying the tecolote owl and the verdict, derived
deterministically from the validated `verdict.value`:

| Verdict | Seal asset | Tone |
| --- | --- | --- |
| `looks_good` | `assets/seal-looks-good.svg` | green — no findings |
| `looks_good_with_notes` | `assets/seal-looks-good-with-notes.svg` | blue — notes, no blockers |
| `changes_required` | `assets/seal-changes-required.svg` | red — changes requested |

The seal is a Markdown image served from the canonical repository at the release tag matching
the package version (`raw.githubusercontent.com/ricardoglez/tecolote/v<version>/assets/`), so the
image stays immutable for that release. Self-hosted installs or forks can pass `sealBaseUrl` to
`renderReview` (or set `TECOLOTE_SEAL_BASE_URL` for `publishReview`) to serve the seals from their
own copy, for example `https://gitea.example.com/your-user/tecolote/raw/tag/v0.2.0/assets`;
trailing slashes are normalized. The renderer stays pure: the environment only applies when the
publisher resolves it. Its alt text carries the verdict, its meaning and the reviewed commit
(`head_sha`) if the image cannot load.

### Limitations

- `validate_review` validates schema, evidence, tool-backed blocker rules and the verdict gate;
  it does not judge prose quality or whether every possible defect was found.
- In remote mode `validate_review` checks the pack identity against a freshly reconstructed pack:
  `pack_hash` for v1 (it includes the `ci` snapshot, so a CI change between `get_review_pack` and
  `validate_review` is a pack hash mismatch) and `source_hash` + `evidence_hash` for v2 (the v2
  pack is rebuilt with merge-base and diagnostics). `publish_validated_review` does the same
  before publishing.
- Evidence is required for blocker/important findings; unsafe paths, symlinks out of the head,
  line-out-of-range quotes and hash mismatches are rejected or downgraded. Quote comparison
  normalizes whitespace; use `line`/`end_line` for ranges.
- Analyzer/check execution is opt-in and unsandboxed at the OS level (sanitized offline env only);
  the pack never runs repository tests — CI is the test signal. `prisma migrate diff` and similar
  database checks are the repo's job, not a pack gate.
- CodeGraph symbol results are heuristic (see above), bounded by a 25 s section budget, and must not
  be treated as a deterministic gate. Optional `checks[]` are repository-authored commands; review
  them before enabling.
- Review quality is model-dependent. `evals/` contains the golden set, offline evaluator, the
  recorded baseline (`evals/baseline-2026-12.md`), the v3 evaluation report
  (`evals/eval-v3-2026-12-16.md`) and the v4 report (`evals/eval-v4-2026-12-26.md`); the
  evaluator scores stability, evidence validity, blocker recall and false positives, and uses an
  offline `ci: unavailable` pack, so every eval review must carry an `origin: ci` acknowledgment
  finding (validation now rejects unacknowledged pack health). The v4 report documents that as a
  gate/version change, not a model regression. See
  [the golden set](#the-golden-set-evaluating-the-reviewer-with-code) for the case list and
  metrics.

## Architecture

```text
src/
├── index.ts                  # MCP server entry point (registers all 21 tools)
├── client.ts                 # HTTP client for the Gitea API
├── errors.ts                 # Typed error classes
├── pagination.ts             # Base64 cursor pagination
├── cli/
│   └── review-pack.ts         # `tecolote-review-pack` CLI (prints the ReviewPack JSON)
├── tools/
│   ├── tool-error.ts         # ok() / asToolError() helpers
│   ├── list-prs.ts           # List PRs
│   ├── get-pr.ts             # Get one PR
│   ├── get-pr-diff.ts        # Get the unified diff
│   ├── get-commit-status.ts  # Combined CI status of a commit ref
│   ├── get-review-pack.ts    # Deterministic ReviewPack JSON of a PR head
│   ├── get-review-evidence.ts # Bounded snapshot lines (new/old side) + identity
│   ├── validate-review.ts    # Review JSON validation + verdict/event gate
│   ├── publish-validated-review.ts # Validated, idempotent publication path
│   ├── get-cached-review.ts  # Read-only lookup of validated reviews by PR head
│   ├── create-pr.ts          # Open a PR
│   ├── update-pr.ts          # Edit title, body or state
│   ├── comment-pr.ts         # Timeline comment
│   ├── list-review-comments.ts # List review threads
│   ├── reply-comment.ts      # Reply inside a review thread
│   ├── resolve-comment.ts    # Resolve a review thread
│   ├── unresolve-comment.ts  # Reopen a review thread
│   ├── submit-review.ts      # Review with approve/changes/comment + inline comments
│   ├── inline-comment.ts     # [DEPRECATED] inline comment
│   ├── inline-suggestion.ts  # [DEPRECATED] code suggestion
│   ├── approve-pr.ts         # Approve (wrapper over submit-review)
│   └── reject-pr.ts          # Request changes (wrapper over submit-review)
├── types/                    # One .types.ts per module; never inline
│   ├── client.types.ts       # ClientOptions, ReviewEvent/State, enums
│   ├── mcp.types.ts          # MCP server types
│   ├── pagination.types.ts
│   ├── pr.types.ts           # Shared Zod schemas
│   ├── gitea.types.ts        # Gitea API shapes
│   ├── review.types.ts       # ReviewPack / Review / validation types
│   └── tools/                # Per-tool argument and result types
├── review/                   # Deterministic review pipeline
│   ├── pack.ts               # assembleReviewPack / buildReviewPack, pack_hash
│   ├── pack-service.ts       # ReviewPackService shared by the MCP tool and the CLI
│   ├── pack-health.ts        # computePackHealth: CI/specs/policy/analyzers/truncation facts
│   ├── policy.ts             # .tecolote.yaml v1 parser
│   ├── specs.ts              # OpenSpec requirements + validation/list evidence
│   ├── diff.ts, worktree.ts, canonical.ts, ci.ts
│   ├── evidence.ts, content-hash.ts, hash.ts  # snapshot evidence, file hashes, source/evidence hashes
│   ├── validate.ts, gate.ts, validation-errors.ts # evidence verification + pure verdict→event gate
│   ├── render.ts, pipeline.ts, publish.ts, cache.ts, reconcile.ts, context.ts
│   ├── publication-key.ts, publication-store.ts  # idempotency key + durable publication store
│   ├── symbols.ts            # Optional CodeGraph provider (heuristic, budgeted)
│   ├── yaml-lite.ts          # Shared YAML-subset parser (policy + analyzers)
│   └── analyzers/            # Opt-in tsc, ast-grep, eslint, knip, dependency-cruiser, policy checks
└── __tests__/                # Vitest suite — 64 test files / 812 tests
```

## Development

```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # Vitest suite (64 files / 812 tests)
pnpm build       # tsc → dist/
pnpm review-pack -- --owner … --repo … --number …   # build a ReviewPack JSON locally
python3 -m unittest discover -s evals -v   # eval harness unit tests
openspec validate --all --strict           # OpenSpec specs + active changes
```

CI (`.gitea/workflows/ci.yml`) runs install, typecheck, tests, build, the Python eval unit tests
(`python3` + `python3-yaml` + PyYAML) and `openspec validate --all --strict` with
`@fission-ai/openspec@1.14.3` pinned.

This project follows strict TDD (RED-GREEN-REFACTOR) with [OpenSpec](https://openspec.dev): every
tool lands through its own spec change and PR. Types live in `src/types/*.types.ts`, never inline.
Project conventions and rules for coding agents live in [`openspec/config.yaml`](openspec/config.yaml)
and [`AGENTS.md`](AGENTS.md).

Development happens on a self-hosted Gitea instance; the GitHub repository is a published mirror.

## License

MIT © Ricardo González
