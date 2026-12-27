## Context

Greenfield project. The existing codebase is empty. The MCP server must run locally over stdio and communicate with a self-hosted Gitea instance via its REST API. The TypeScript MCP SDK (`@modelcontextprotocol/sdk`) is the most mature framework.

See proposal.md for motivation and specs/pr-management/spec.md for requirements.

## Goals / Non-Goals

**Goals:**
- Provide crisp, well-described tools an LLM can reason about without handholding
- Translate Gitea's REST API errors into actionable messages
- Use opaque cursors for pagination (never leak page numbers)
- One tool per file for clean extensibility to other Gitea domains

**Non-Goals:**
- Webhook or event-driven integration
- SSE/HTTP transport (stdio only for v1)
- Git operations (clone, push, blame) — this is API-level PR management only

## Decisions

**1. stdio transport over SSE**

The MCP server starts as a subprocess of the LLM client. stdio is simpler to set up, requires no port management, and is the default for local dev tools. SSE would be added later only if shared/remote access is needed.

**2. Flat `src/tools/` directory vs. domain subdirectories**

With only 9 PR tools in v1, a flat `src/tools/` keeps things simple. When a second domain (e.g., issues) is added, the files move to `src/tools/pr/` and `src/tools/issues/`. Premature nesting adds ceremony with no benefit.

**3. Dedicated `client.ts` with typed errors vs. per-tool fetch calls**

A single API client handles auth, retries, timeouts, and error translation. Tool files focus on input parsing and output shaping. Without a shared client, error handling and retry logic would be duplicated across 9 files.

**4. Gitea review API abstraction**

Gitea's API treats inline comments, suggestions, approve, and reject as a single "review" concept. The server abstracts this: `inline_comment` and `inline_suggestion` fire individual review comments, while `approve_pr` and `reject_pr` submit standalone reviews. In v1, each call is independent — we do not batch inline comments into a pending review before submitting approve/reject. This keeps tool behavior predictable and stateless.

**5. Pagination cursors as base64-encoded page pointers**

Gitea uses `page`/`limit` query params. The server encodes these into an opaque base64 cursor string. The model only ever sees `next_cursor` — never a page number or total count. This hides the pagination mechanism from the model and allows switching to key-based pagination later without changing the tool interface.

**6. Tool naming: snake_case, verb-first**

Following MCP conventions: `list_prs`, `get_pr`, `create_pr`, `comment_pr`, `inline_comment`, `inline_suggestion`, `approve_pr`, `reject_pr`. Consistent prefixing makes the tool set scannable.

**7. Plain module imports — no DI framework**

NestJS and DI containers add overhead without benefit for this project. The dependency graph is flat: 9 tool files each import one shared `GiteaClient`. Plain ES module imports keep things simple. If the project grows to 50+ tools across multiple domains and the single-client pattern strains, adding tsyringe later is a 15-minute refactor.

**8. TDD with vitest — one red-green-refactor cycle per behavior**

Every unit of behavior starts with a failing test that exercises the public interface, then the minimal code to make it pass, then cleanup while GREEN. Tests pin observable behavior (inputs → outputs, error messages), never internal helpers or private state. `vitest` is the test runner — fast, zero-config with TypeScript, native `fetch` mocking via `vi.fn()`.

## Risks / Trade-offs

- **Risk:** Gitea API version changes could break the client layer → **Mitigation:** Client is a single file (`client.ts`); updates are localized. Base URL is configurable, so API version paths can be adjusted.
- **Risk:** Large PR diffs could exceed MCP response size limits → **Mitigation:** Document this limitation in tool description so the model knows to target specific files via `get_pr_diff` (Gitea supports file-level diff filtering in a future iteration).
- **Risk:** Inline comments fire independently, not batched into a single review → **Mitigation:** Document in tool descriptions. Gitea renders them as individual review comments regardless. A future v2 could add a `start_review` / `submit_review` workflow for batching.
