# pr-management Specification

## Purpose
Provides LLM agents the ability to create, read, review, and manage pull requests on a self-hosted Gitea instance through MCP tools.

## Requirements

### Requirement: List pull requests

The system SHALL allow listing pull requests for a given repository, optionally filtered by state (open, closed, all). Results MUST be paginated via opaque cursors.

#### Scenario: List open PRs

- **WHEN** the agent lists PRs for a repo with no state filter
- **THEN** the system returns the first page of open PRs, each with number, title, author, state, and URL

#### Scenario: Filter by state

- **WHEN** the agent lists PRs with state "closed"
- **THEN** the system returns only closed PRs

#### Scenario: Paginate results

- **WHEN** the agent lists PRs and a `next_cursor` is returned
- **THEN** the agent can pass that cursor back to retrieve the next page of results

#### Scenario: Invalid repo

- **WHEN** the agent lists PRs for a repo that does not exist
- **THEN** the system returns a human-readable error indicating the repo was not found

### Requirement: Get pull request details

The system SHALL return full details of a specific pull request given owner, repo, and PR number.

#### Scenario: Get existing PR

- **WHEN** the agent requests a PR by owner, repo, and number
- **THEN** the system returns the PR's number, title, body, author, state, base branch, head branch, and URL

#### Scenario: Get non-existent PR

- **WHEN** the agent requests a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Get pull request diff

The system SHALL return the raw unified diff of a specific pull request.

#### Scenario: Get PR diff

- **WHEN** the agent requests the diff for an existing PR
- **THEN** the system returns the full unified diff as a string

#### Scenario: Get diff for non-existent PR

- **WHEN** the agent requests a diff for a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Create pull request

The system SHALL allow creating a new pull request with a title, head branch, base branch, and optional body.

#### Scenario: Create a PR

- **WHEN** the agent creates a PR with title, head, base, and body
- **THEN** the system returns the new PR's number and URL

#### Scenario: Create PR with missing required fields

- **WHEN** the agent attempts to create a PR without a title, head, or base
- **THEN** the system returns a validation error indicating which fields are missing

### Requirement: Comment on pull request

The system SHALL allow adding a top-level comment to a pull request.

#### Scenario: Add PR comment

- **WHEN** the agent adds a comment with a body to an existing PR
- **THEN** the system returns the comment ID and URL

#### Scenario: Comment on non-existent PR

- **WHEN** the agent attempts to comment on a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Add inline comment on pull request

The system SHALL allow adding a comment on a specific line of a specific file within a pull request diff. The tool SHALL return `review_id` (the created review id) and `comment_id` (the created thread comment id, resolved with one follow-up read of that review's comments), keeping `id` as a deprecated alias of `review_id`. `comment_id` SHALL be `null` with a `warning` when the created comment cannot be matched unambiguously, and the tool SHALL NOT post a second review.

#### Scenario: Add inline comment

- **WHEN** the agent adds an inline comment with body, file path, and line number to an existing PR
- **THEN** the system returns `review_id` and `comment_id` (the thread comment id, or `null` with a `warning` if it cannot be matched)
- **AND** `id` SHALL equal `review_id`
- **AND** the system SHALL NOT create a second review to resolve the comment id

#### Scenario: Inline comment on non-existent PR

- **WHEN** the agent attempts to add an inline comment on a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Add inline code suggestion

The system SHALL allow adding an inline comment that includes a suggested code change on a specific line of a specific file within a pull request diff. The tool SHALL return `review_id` and `comment_id` (with the same resolution and alias rules as inline comments).

#### Scenario: Add inline suggestion

- **WHEN** the agent adds an inline suggestion with body, file path, line number, and suggested code to an existing PR
- **THEN** the system returns `review_id` and `comment_id` with the suggestion rendered as a code change block
- **AND** `comment_id` SHALL be `null` with a `warning` when it cannot be matched unambiguously, without a second POST

#### Scenario: Inline suggestion on non-existent PR

- **WHEN** the agent attempts to add an inline suggestion on a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Approve pull request

The system SHALL allow submitting an approving review on a pull request. The returned review state SHALL use the `ReviewState` enum value.

#### Scenario: Approve PR

- **WHEN** the agent approves a PR
- **THEN** the system returns the review state as `APPROVED`

#### Scenario: Approve non-existent PR

- **WHEN** the agent attempts to approve a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Reject pull request

The system SHALL allow submitting a "request changes" review on a pull request, with an optional body explaining the rejection. The returned review state SHALL use the `ReviewState` enum value.

#### Scenario: Reject PR with reason

- **WHEN** the agent rejects a PR with a body explaining why
- **THEN** the system returns the review state as `REQUEST_CHANGES`

#### Scenario: Reject PR without reason

- **WHEN** the agent rejects a PR without providing a body
- **THEN** the system still submits the review with state `REQUEST_CHANGES`

#### Scenario: Reject non-existent PR

- **WHEN** the agent attempts to reject a PR that does not exist
- **THEN** the system returns a human-readable error indicating the PR was not found

### Requirement: Authentication and configuration

The system SHALL authenticate to Gitea using a personal access token provided via the `GITEA_TOKEN` environment variable, and SHALL target a Gitea instance at the URL provided via the `GITEA_BASE_URL` environment variable.

#### Scenario: Missing token

- **WHEN** the server starts without `GITEA_TOKEN` set
- **THEN** the system fails to start with a clear error message

#### Scenario: Missing base URL

- **WHEN** the server starts without `GITEA_BASE_URL` set
- **THEN** the system fails to start with a clear error message

#### Scenario: Expired or invalid token

- **WHEN** the agent performs an action with an invalid or expired token
- **THEN** the system returns "Authentication failed. Check your GITEA_TOKEN."

### Requirement: Error handling

The system SHALL translate Gitea API HTTP errors into human-readable, actionable error messages. The system SHALL retry `429` (rate limit) on any method and `5xx` only on read methods (`GET`), with exponential backoff up to 3 attempts; it SHALL honor a `Retry-After` response header when present. The system SHALL NOT retry `5xx` responses to `POST` or `PATCH`: a mutation that returned a server error is surfaced as-is because it may have been applied.

#### Scenario: Rate limited

- **WHEN** Gitea returns a 429 status
- **THEN** the system retries up to 3 times with exponential backoff, and if still rate limited, returns a message with the retry-after duration

#### Scenario: Rate limited on a mutation honors Retry-After

- **WHEN** a `PATCH` request receives 429 with a `Retry-After` header
- **THEN** the system retries after the delay indicated by `Retry-After` (instead of the fixed backoff)
- **AND** retries up to 3 attempts in total

#### Scenario: Server error on a read is retried

- **WHEN** a `GET` request receives a 5xx status
- **THEN** the system retries up to 3 attempts

#### Scenario: Server error on a mutation is not retried

- **WHEN** a `POST` or `PATCH` request receives a 5xx status
- **THEN** the system SHALL perform exactly one request and surface the typed error
- **AND** SHALL NOT retry

#### Scenario: Permission denied

- **WHEN** Gitea returns a 403 status
- **THEN** the system returns "You do not have permission to perform this action." followed by the reason Gitea sent (for example the missing token scope)
- **AND** the message MUST NOT claim that the token is invalid or expired: a 403 means the token is valid but lacks a permission

#### Scenario: Network timeout

- **WHEN** a request to Gitea times out
- **THEN** the system returns "Request to Gitea at {url} timed out after {timeout}s."
