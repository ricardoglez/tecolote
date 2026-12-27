# Gitea MCP Server — Design Spec

**Date:** 2026-07-29
**Status:** Approved

## Overview

An MCP (Model Context Protocol) server that exposes Gitea pull request operations as tools for LLM clients (opencode, Claude Desktop, etc.). The server wraps Gitea's REST API for PR workflows — creating, reviewing, commenting, and approving/rejecting pull requests.

## Architecture

```
LLM Client (opencode / Claude Desktop)
        │ stdio (JSON-RPC)
────────┼───────────────────────────
MCP Server (src/index.ts)
 ┌─────────────────────────────────────┐
 │ Tool Handlers (src/tools/)          │
 │  list_prs  get_pr  get_pr_diff      │
 │  create_pr  comment_pr              │
 │  inline_comment  inline_suggestion  │
 │  approve_pr  reject_pr              │
 └──────────────┬──────────────────────┘
 ┌──────────────┴──────────────────────┐
 │ Gitea API Client (src/client.ts)    │
 │  auth, retries, typed errors,       │
 │  pagination helpers                 │
 └──────────────┬──────────────────────┘
────────────────┼────────────────────────
                │ HTTPS (REST)
────────────────┼────────────────────────
               Gitea (self-hosted)
```

- **Transport:** stdio via `@modelcontextprotocol/sdk` `StdioServerTransport`
- **Language:** TypeScript
- **Runtime:** Node.js (EOL >=22)
- **Configuration:** `GITEA_BASE_URL` and `GITEA_TOKEN` environment variables; optional `GITEA_TIMEOUT_MS` (default 30000)

## Tools (v1)

Every tool takes `owner` and `repo` (required for scoping to a repository). Tools that act on a specific PR validate the PR exists before mutating.

| Tool | Input | Output |
|------|-------|--------|
| `list_prs` | `owner`, `repo`, `state?` (open/closed/all), `cursor?` | `{items: [{number, title, author, state, url}], next_cursor?}` |
| `get_pr` | `owner`, `repo`, `number` | Full PR object (number, title, body, author, state, base/head, url) |
| `get_pr_diff` | `owner`, `repo`, `number` | Raw unified diff as string |
| `create_pr` | `owner`, `repo`, `title`, `head`, `base`, `body?` | `{number, url}` |
| `comment_pr` | `owner`, `repo`, `number`, `body` | `{id, url}` |
| `inline_comment` | `owner`, `repo`, `number`, `body`, `path`, `line` | `{id}` |
| `inline_suggestion` | `owner`, `repo`, `number`, `body`, `path`, `line`, `suggestion` | `{id}` |
| `approve_pr` | `owner`, `repo`, `number` | `{state: "approved"}` |
| `reject_pr` | `owner`, `repo`, `number`, `body?` | `{state: "changes_requested"}` |

**Gitea review mapping:** Gitea uses a unified "review" concept. `approve_pr` submits a review with state `approved`. `reject_pr` submits a review with state `request_changes`. `inline_comment` and `inline_suggestion` create individual review comments (Gitea batches these into a pending review if multiple are sent before a final approve/reject). To keep things simple in v1, each inline comment/suggestion fires immediately as its own review comment, and approve/reject are standalone review submissions.

## Error Handling

All tools return structured, human-readable error messages. The client layer translates HTTP errors:

| HTTP Status | Model-facing message |
|-------------|---------------------|
| 401 | `Authentication failed. Check your GITEA_TOKEN.` |
| 403 | `You do not have permission to perform this action on {owner}/{repo}.` |
| 404 | `Pull request {owner}/{repo}#{number} not found.` |
| 429 | `Rate limit exceeded. Retry after {retry_after} seconds.` |
| Network timeout | `Request to Gitea at {url} timed out after {timeout}s.` |
| 5xx / other | `Unexpected error from Gitea: {status} {message}` |

The client applies automatic retries with exponential backoff (up to 3 attempts) on 429 and 5xx responses.

## Pagination

Gitea's API uses page-based pagination (`page`, `limit` query params). The server translates this into opaque cursors for the LLM:

- `list_prs` returns `{items, next_cursor?}` where `next_cursor` is a base64-encoded page pointer
- The LLM passes `next_cursor` as `cursor` to continue
- The model never sees page numbers or total counts — only "more results available"

## Project Structure

```
server/
  src/
    index.ts              # MCP entry point (stdio transport)
    client.ts             # Gitea API client (auth, retries, typed errors)
    pagination.ts         # Cursor encode/decode helpers
    errors.ts             # MCP-friendly error formatting
    tools/
      list_prs.ts
      get_pr.ts
      get_pr_diff.ts
      create_pr.ts
      comment_pr.ts
      inline_comment.ts
      inline_suggestion.ts
      approve_pr.ts
      reject_pr.ts
  package.json
  tsconfig.json
  evals.xml               # 10 eval questions
  README.md
```

## Extensibility

Each tool is one file in `src/tools/`. Adding a new domain (e.g., issues, repos) means:
1. Add a new directory: `src/tools/issues/`
2. Add tool files following the same pattern (one file per tool)
3. Register in `src/index.ts`

The `client.ts` is the single source of truth for API communication and is domain-agnostic — new tool files just import from it.

## Eval Plan

10 questions covering:
- Happy path: create a PR, add a comment, approve it (3)
- Read + write: list open PRs, get diff, add inline suggestion (2)
- Error recovery: list PRs on non-existent repo, comment on non-existent PR (2)
- Pagination: list PRs across multiple pages (1)
- Cross-tool composition: find PR by title, get its diff, suggest a change (2)
