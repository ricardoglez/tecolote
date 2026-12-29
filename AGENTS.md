# AGENTS.md — working in tecolote

Entry point for AI coding agents (opencode, Claude Code, Hermes, Codex, etc.) working in this repo.
`openspec/config.yaml` holds the machine-readable project context and spec rules: **read it before
proposing a change** — when this file and `openspec/config.yaml` overlap, both apply.

## What this is

**tecolote** is an MCP server (stdio, TypeScript ESM, Node >= 22) that wraps the Gitea REST API for
pull-request management and code review. It is published on npm as `tecolote` (bin `tecolote-mcp`)
and is developed in its Gitea origin, mirrored publicly at `ricardoglez/tecolote` (pull requests go to the origin; see below). Reviewers are human-in-the-loop by design:
the server never approves or merges on its own.

## Commands

```bash
pnpm install --frozen-lockfile   # pnpm only — never npm
pnpm typecheck                   # tsc --noEmit
pnpm typecheck:tests             # vitest --typecheck.only (contratos en *.test-d.ts)
pnpm test                        # vitest run (unit + integration tests)
pnpm build                       # tsc → dist/
pnpm start                       # node dist/index.js (stdio MCP server)
openspec validate --all --strict # when the working tree has openspec/ changes
openspec list                    # pending / complete openspec changes
```

CI (`.gitea/workflows/ci.yml`) runs the same gate on every PR: install → typecheck →
typecheck:tests → test → build.
Never leave a PR with red CI or skipped gates. Several tests pin the registered tool list or counts
(`src/__tests__/index.test.ts`, `integration.test.ts`): update them deliberately when adding or
removing tools.

## Layout

```
src/
  index.ts          # MCP server entry; registers every tool
  client.ts         # Gitea REST API HTTP client
  errors.ts         # Typed error classes + HTTP → readable message mapping
  pagination.ts     # Opaque base64 cursor pagination
  tools/            # One file per tool; tool-error.ts has ok()/asToolError()
  types/            # *.types.ts modules (never inline types); types/tools/ per tool
  __tests__/        # Vitest tests; tools/ per tool
scripts/            # test-tool.sh (manual stdio tool probe)
openspec/           # config.yaml + specs/ (source of truth) + changes/ (pending deltas)
docs/               # design notes and evals
.gitea/             # PR template + CI workflow
```

## Conventions (hard rules)

- **Types never inline.** Every interface/type lives in a dedicated `*.types.ts` (per module under
  `src/types/`, per tool under `src/types/tools/`). Implementation files import them. ESM imports
  use the `.js` extension (NodeNext).
- **Zod schemas**: reuse shared fields from `src/types/pr.types.ts` (`owner`, `repo`, `number`), compose
  with `.extend()`; never redefine them per tool.
- **Tool errors**: always `ok(text)` and `asToolError(error, context)` from `src/tools/tool-error.ts`.
  No inline `isError` boilerplate. Translate every HTTP error into a human-readable message.
- **One tool per file, one function per tool.** Plain ES module imports — no classes except typed
  errors; no DI frameworks (no NestJS, tsyringe, inversify).
- **Transport**: stdio via `@modelcontextprotocol/sdk` only. Auth via `GITEA_TOKEN` and
  `GITEA_BASE_URL` env vars. Never print, log, or commit tokens; keep secrets out of the repo.
- **Pagination**: opaque base64 cursors built in `pagination.ts`; never leak page numbers into tool
  inputs or outputs.
- **Read-only tools stay read-only** when they feed reviewers (e.g. `get_commit_status`). Never add
  auto-approve/auto-merge behavior: tecolote's ceiling is `comment` / `request_changes`, the merge
  decision is human.
- **Gitea 28.4 quirks** to preserve: combined commit status returns `statuses: null` when there are
  no checks — normalize to `[]` (`total_count: 0` means "no checks", not "green"); inline comment
  anchors use `new_position`/`old_position`; `line 0` in review comments maps to `null`. Deprecated
  tools (`inline-comment`, `inline-suggestion`) keep working unless a spec change says otherwise.

## How changes land

- **Spec first (OpenSpec).** Every behavior change gets a change directory under
  `openspec/changes/<name>/` with `proposal.md`, `design.md` (each decision lists the alternatives
  considered and why they were rejected), `tasks.md` (one RED-GREEN-REFACTOR cycle per task, tasks
  ≤30 min), and `specs/**/spec.md` deltas (`ADDED` / `MODIFIED` / `REMOVED` requirements; scenarios
  use `####` headers; every requirement has at least one error/edge scenario). Validate with
  `openspec validate <name> --strict`.
- **TDD**: never implementation before the failing test; never all tests up front; never refactor
  while red. Tests are vitest.
- **Branches**: `task/<n>-<short-desc>` (n = the PR/issue number when known). `main` is protected;
  don't commit or push directly to it, don't rewrite its history, don't force-push shared branches.
- **PRs on Gitea** (origin). The GitHub repo is a mirror — never open PRs there. Follow
  `.gitea/PULL_REQUEST_TEMPLATE.md`. **Never merge your own PR**; Ricardo reviews and merges.
- **Archive when done**: once a change's tasks are complete and its PR is merged, archive the change
  directory under `openspec/changes/archive/YYYY-MM-DD-<name>/` in a separate `chore(openspec)` PR.
- **Commits**: conventional commits (`feat(tools):`, `fix(review):`, `docs(openspec):`, `chore(...)`).
- **Evidence, no guesses**: paste real command output (tests, typecheck, build, openspec validate,
  live E2E against Gitea — using env-provided tokens only) into the PR/tasks. If something could not
  be verified, say so; don't present assumptions as facts.
- Keep diffs focused: no drive-by refactors mixed into a feature PR. When you hit an unrelated bug,
  file it as its own change.

## ReviewPack policy and evidence flow (v3)

- Optional `.tecolote.yaml` v1: only top-level `version`, `symbols`, `checks`, `rules`, `limits`;
  parser subset is mappings/sequences/flow collections/single-line scalars (no block scalars);
  invalid policy is recorded as `policy.status: invalid` and the pack remains valid. Full example
  lives in `README.md` § Configuration.
- `run_checks` / `--run-checks` is **false** by default: analyzers and `checks[]` never execute
  without opt-in; no package installation; timeout; sanitized offline env; CI is the test source of
  truth (pack never runs repo tests). `symbols: codegraph` is optional heuristic tree-sitter graph
  data (`confidence: 0.6`, `unavailable` without `.codegraph`/CLI) and is never a gate.
- Flow: `get_review_pack` (ReviewPack frozen at head, deterministic `pack_hash`) → agent writes a
  strict Review JSON v1 (`schema_version: "1"`, `head_sha`, `pack_hash`, findings with
  `severity/category/origin/path/start_line/summary` + `evidence[]` entries carrying `path`,
  `line`, `quote`, `content_sha256` of the whole head file) → `validate_review` verifies schema,
  evidence quotes/hashes, downgrades agent blockers without valid evidence to `important`, rejects
  tool-backed blockers without `rule_id` + verified evidence, and computes verdict/event through
  the pure gate (never `approve`) → deterministic renderer (Markdown + non-overlapping inline
  comments for blocker/important) → submit. Review cache key is `(owner, repo, head_sha,
  pack_hash, prompt_hash, model_id)`; a hit reuses the identical validated/rendered review without
  an LLM call.
- Limitations: validator checks schema/evidence/gate rules, not review completeness or prose;
  OS-level sandbox is absent (only sanitized offline env); CodeGraph symbols are heuristic and
  macros of C/C++ are not symbols; quote comparison collapses whitespace; optional `checks[]` are
  repo-authored commands; quality is model-dependent (`evals/` has golden set, offline evaluator
  and `evals/baseline-2026-12.md`; evaluator uses an offline `ci: unavailable` pack). Full text in
  `README.md` / `README.es.md` § Limitations.

## Environment for live checks

- `GITEA_BASE_URL` and `GITEA_TOKEN` (scopes: `write:repository`, `write:issue`; add `read:user` only
  if needed) let you exercise tools against a real Gitea instance. Use a scratch repo/PR for E2E and
  clean up; never point probes at someone else's PRs or post real reviews unless that is the task.
- Manual stdio probe: `scripts/test-tool.sh` or MCP Inspector (see README "Development").
- The MCP client config example lives in `.mcp.json`; package/repo metadata in `package.json`.
