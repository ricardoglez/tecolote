# submit-review Specification

## Purpose
How the server handles pull request reviews in Gitea. It defines the `submit_review` tool (one review with an event —approve, request changes or comment— plus optional inline comments), keeps `approve_pr` and `reject_pr` as thin wrappers over it, marks the old inline tools as deprecated, and adds `resolve_comment` / `unresolve_comment` to close and reopen review threads. It also pins the `ReviewEvent` and `ReviewState` enums the tools expose.

## Requirements

### Requirement: Review event enum
The system SHALL define a TypeScript enum `ReviewEvent` with values: `Approve = "approve"`, `RequestChanges = "request_changes"`, `Comment = "comment"`. The `submit_review` tool SHALL accept `event` as this enum type.

#### Scenario: Event enum values
- **WHEN** the user inspects the `ReviewEvent` enum
- **THEN** it SHALL contain `Approve`, `RequestChanges`, and `Comment`
- **AND** each SHALL map to its lowercase kebab-case string value

### Requirement: Review state enum
The system SHALL define a TypeScript enum `ReviewState` with values: `Approved = "APPROVED"`, `RequestChanges = "REQUEST_CHANGES"`, `Comment = "COMMENT"`, `Pending = "PENDING"`. The `submit_review` tool SHALL return `state` as this enum type.

#### Scenario: State enum values
- **WHEN** the user receives a `submit_review` response
- **THEN** the `state` field SHALL be of type `ReviewState`
- **AND** SHALL be one of the four valid UPPER_CASE string values

### Requirement: Submit a pull request review

The system SHALL provide a tool `submit_review` that creates a Pull Request Review in Gitea. The tool SHALL support submitting a review with an approval event, a request for changes, or a comment-only review, along with an optional summary body and optional inline code comments. The `event` field SHALL use the `ReviewEvent` enum and the response `state` SHALL use the `ReviewState` enum.

#### Scenario: Approve a pull request
- **WHEN** the user calls `submit_review` with `event: "approve"` and no `comments`
- **THEN** the system SHALL POST `{"event": "APPROVED"}` to `/repos/{owner}/{repo}/pulls/{number}/reviews`
- **AND** return the review id, state "APPROVED", and html_url

#### Scenario: Request changes on a pull request
- **WHEN** the user calls `submit_review` with `event: "request_changes"` and `body: "Needs more tests"`
- **THEN** the system SHALL POST `{"event": "REQUEST_CHANGES", "body": "Needs more tests"}` to `/repos/{owner}/{repo}/pulls/{number}/reviews`
- **AND** return the review id, state "REQUEST_CHANGES", and html_url

#### Scenario: Comment-only review with inline comments
- **WHEN** the user calls `submit_review` with `event: "comment"` and `comments: [{path: "src/index.ts", body: "Nice work", line: 10}]`
- **THEN** the system SHALL POST `{"event": "COMMENT", "comments": [{"path": "src/index.ts", "body": "Nice work", "new_position": 10}]}` to `/repos/{owner}/{repo}/pulls/{number}/reviews`
- **AND** return the review id, state "COMMENT", and html_url

#### Scenario: Full code review with summary and multiple inline comments
- **WHEN** the user calls `submit_review` with `event: "request_changes"`, `body: "A few issues"`, and `comments: [{path: "a.ts", body: "fix this", line: 5}, {path: "b.ts", body: "and this", line: 42}]`
- **THEN** the system SHALL include both comments in the `comments` array of the POST body
- **AND** each comment SHALL carry `new_position` with its line number
- **AND** return the review with both comments associated

#### Scenario: Validation error when event is missing
- **WHEN** the user calls `submit_review` without `event`
- **THEN** the system SHALL throw a `ValidationError`

#### Scenario: Validation error when event is invalid
- **WHEN** the user calls `submit_review` with `event: "invalid"`
- **THEN** the system SHALL throw a `ValidationError`

#### Scenario: Not found error
- **WHEN** the PR does not exist
- **THEN** the system SHALL return a tool error with "not found" message

### Requirement: Anchor inline comments with diff positions

Each inline comment SHALL be anchored with Gitea's `new_position` (new side of the diff) or `old_position` (old side), and a comment that declares neither SHALL be rejected by the input schema.

#### Scenario: Old line comment
- **WHEN** the user calls `submit_review` with `comments: [{path: "a.ts", body: "old code", old_line: 8}]`
- **THEN** the system SHALL set `old_position: 8` (Gitea's left side of the diff)
- **AND** the payload SHALL NOT contain `new_position` for that comment

#### Scenario: Comment on both sides of the diff
- **WHEN** the user calls `submit_review` with `comments: [{path: "a.ts", body: "moved", line: 12, old_line: 9}]`
- **THEN** the payload SHALL carry both `new_position: 12` and `old_position: 9`

#### Scenario: Comment without an anchor is rejected before the request
- **WHEN** the user calls `submit_review` with a comment that has neither `line` nor `old_line`
- **THEN** the input validation SHALL fail
- **AND** no HTTP request SHALL be made
- **AND** the message SHALL name the comment that is missing the anchor

#### Scenario: The anchor is honored by Gitea
- **WHEN** a review is created with `line: 215` on a file that has that line in the diff
- **THEN** the stored comment SHALL come back from `GET /pulls/{index}/reviews/{id}/comments` with `position == 215`

### Requirement: approve_pr remains as wrapper

The system SHALL keep `approve_pr` as a public tool that internally delegates to `submit_review({event: "approve"})`. The external interface of `approve_pr` SHALL NOT change (backward compatible). Its result SHALL be the `{ state }` object derived from `submit_review`'s result, with the state value from the `ReviewState` enum.

#### Scenario: Approve PR via wrapper

- **WHEN** the user calls `approve_pr(owner, repo, number)`
- **THEN** the system SHALL call `submit_review` with `event: "approve"`
- **AND** return `{ state: "APPROVED" }`

### Requirement: reject_pr remains as wrapper

The system SHALL keep `reject_pr` as a public tool that internally delegates to `submit_review({event: "request_changes", body})`. The external interface of `reject_pr` SHALL NOT change (backward compatible). Its result SHALL be the `{ state }` object derived from `submit_review`'s result, with the state value from the `ReviewState` enum.

#### Scenario: Reject PR via wrapper

- **WHEN** the user calls `reject_pr(owner, repo, number, "Missing tests")`
- **THEN** the system SHALL call `submit_review` with `event: "request_changes"` and `body: "Missing tests"`
- **AND** return `{ state: "REQUEST_CHANGES" }`

### Requirement: inline_comment deprecated
The system SHALL deprecate `inline_comment` by marking its description as deprecated. The tool SHALL remain functional but clients SHALL be guided to use `submit_review` with `comments[]` instead.

#### Scenario: Deprecated tool description
- **WHEN** the user lists available tools via `tools/list`
- **THEN** the description of `inline_comment` SHALL contain "[DEPRECATED]" and guide users to `submit_review`

### Requirement: inline_suggestion deprecated
The system SHALL deprecate `inline_suggestion` by marking its description as deprecated. The tool SHALL remain functional but clients SHALL be guided to use `submit_review` with `comments[]` instead.

#### Scenario: Deprecated tool description
- **WHEN** the user lists available tools via `tools/list`
- **THEN** the description of `inline_suggestion` SHALL contain "[DEPRECATED]" and guide users to `submit_review`

### Requirement: Resolve a review comment thread
The system SHALL provide a tool `resolve_comment` that closes a pull request review comment thread. The tool SHALL take `owner`, `repo` and `comment_id`, POST to `/repos/{owner}/{repo}/pulls/comments/{comment_id}/resolve`, and return the comment id with `resolved: true`. The request SHALL tolerate a `204 No Content` response: resolve endpoints return no body, so the implementation SHALL NOT attempt to parse JSON from it.

#### Scenario: Resolve a thread
- **WHEN** the user calls `resolve_comment` with a `comment_id` anchored to a file line
- **THEN** the system SHALL POST to `/repos/{owner}/{repo}/pulls/comments/{id}/resolve`
- **AND** return `{ comment_id, resolved: true }`

#### Scenario: Resolving a top-level comment
- **WHEN** the `comment_id` belongs to a comment created with `comment_pr` (a timeline comment)
- **THEN** Gitea SHALL answer 404 because that object has no thread state
- **AND** the tool SHALL return a not-found error naming the comment and the repository

#### Scenario: Missing permission
- **WHEN** Gitea answers 403 because the token lacks the scope for the operation
- **THEN** the error SHALL name the permission problem and the reason Gitea sent
- **AND** it SHALL NOT claim that the token is invalid or expired

### Requirement: Reopen a resolved review comment thread
The system SHALL provide a tool `unresolve_comment` that reopens a previously resolved review comment thread. The tool SHALL take `owner`, `repo` and `comment_id`, POST to `/repos/{owner}/{repo}/pulls/comments/{comment_id}/unresolve`, and return the comment id with `resolved: false`.

#### Scenario: Reopen a thread
- **WHEN** the user calls `unresolve_comment` with the id of a resolved review comment
- **THEN** the system SHALL POST to `/repos/{owner}/{repo}/pulls/comments/{id}/unresolve`
- **AND** return `{ comment_id, resolved: false }`

#### Scenario: Reopening a comment that has no thread
- **WHEN** the `comment_id` belongs to a timeline comment or does not exist
- **THEN** the tool SHALL return a not-found error naming the comment and the repository

### Requirement: Typed submit_review result

`submit_review` SHALL return a JSON payload with `id` (number), `state` (`ReviewState`), `html_url` (string) and `comments` (number of inline comments sent), and the shape SHALL be described by a `SubmitReviewPayload` type in `src/types/tools/submit-review.types.ts` referenced by the tool (the MCP result type keeps extending `McpResult`).

#### Scenario: Typed payload shape

- **WHEN** the user calls `submit_review` with `event: "comment"` and one inline comment
- **THEN** the returned JSON payload SHALL contain `id`, `state`, `html_url` and `comments: 1`
- **AND** the `SubmitReviewPayload` type SHALL name those four fields with their types

### Requirement: submit_review is a low-level primitive

`submit_review` SHALL post the review as given: it SHALL NOT validate the Review JSON, run the deterministic gate or derive the event. Its `approve` event SHALL stay and `approve_pr`/`reject_pr` SHALL keep delegating to it. The validated path is `publish_validated_review`.

#### Scenario: submit_review posts the requested event verbatim

- **WHEN** the caller submits a review with `event: request_changes` and arbitrary comments
- **THEN** `submit_review` SHALL post that event and those comments
- **AND** SHALL NOT run validation or the deterministic gate

#### Scenario: approve remains available on the primitive

- **WHEN** the caller submits `submit_review` with `event: approve`
- **THEN** it SHALL post `APPROVED` as before
- **AND** the tool description SHALL say it is low-level and does not run the deterministic review gate

### Requirement: Mutations are not retried on server errors

`submit_review`, `resolve_comment` and `unresolve_comment` (all `POST` against Gitea) SHALL issue a single write request on a 5xx response. They SHALL NOT retry the mutation, because Gitea may have applied it before failing; `429` is the only status retried on mutations, honoring `Retry-After`. `publish_validated_review` is covered by its own `unknown` state: it never retries the POST automatically and reconciles on the next call.

#### Scenario: submit_review does not retry a 500

- **WHEN** `submit_review` POSTs a review and Gitea responds 500
- **THEN** exactly one `POST /repos/{owner}/{repo}/pulls/{number}/reviews` request SHALL be sent
- **AND** the tool SHALL return a typed server error instead of retrying

#### Scenario: submit_review retries a 429

- **WHEN** `submit_review` POSTs a review and Gitea responds 429 with `Retry-After`
- **THEN** the client SHALL retry after that delay, up to 3 attempts in total

#### Scenario: Thread mutations do not retry a 500

- **WHEN** `resolve_comment` POSTs a review comment and Gitea responds 500
- **THEN** exactly one `POST` request SHALL be sent
- **AND** the error SHALL be surfaced without retry
