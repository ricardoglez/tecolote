## Why

LLM coding agents need to interact with Gitea pull requests — creating, reviewing, commenting, and approving/rejecting them — but have no MCP server to bridge that gap. This fills a void: existing MCP servers target GitHub, not self-hosted Gitea instances.

## What Changes

- New MCP server exposing Gitea PR operations as tools over stdio transport
- 9 tools: list_prs, get_pr, get_pr_diff, create_pr, comment_pr, inline_comment, inline_suggestion, approve_pr, reject_pr
- Server configured via `GITEA_BASE_URL` and `GITEA_TOKEN` environment variables
- Typed Gitea API client with auth, retries, and pagination helpers
- Clean tool-per-file structure for extensibility to other Gitea domains (issues, repos)

## Capabilities

### New Capabilities

- `pr-management`: Create, read, review, and manage pull requests on a self-hosted Gitea instance. Covers listing PRs, fetching PR details and diffs, creating PRs, adding top-level and inline comments, inline code suggestions, approving PRs, and rejecting PRs (request changes).

### Modified Capabilities

<!-- No existing specs to modify — this is a greenfield project -->

## Impact

- New TypeScript project under `server/` with `@modelcontextprotocol/sdk` as primary dependency
- No existing code affected (greenfield)
- Requires Gitea instance with API access and a personal access token
