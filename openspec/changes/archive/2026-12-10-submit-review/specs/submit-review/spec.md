# submit-review

## ADDED Requirements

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
- **THEN** the system SHALL POST `{"event": "COMMENT", "comments": [{"path": "src/index.ts", "body": "Nice work", "new_line_num": 10}]}` to `/repos/{owner}/{repo}/pulls/{number}/reviews`
- **AND** return the review id, state "COMMENT", and html_url

#### Scenario: Full code review with summary and multiple inline comments
- **WHEN** the user calls `submit_review` with `event: "request_changes"`, `body: "A few issues"`, and `comments: [{path: "a.ts", body: "fix this", line: 5}, {path: "b.ts", body: "and this", line: 42}]`
- **THEN** the system SHALL include both comments in the `comments` array of the POST body
- **AND** return the review with both comments associated

#### Scenario: Validation error when event is missing
- **WHEN** the user calls `submit_review` without `event`
- **THEN** the system SHALL throw a `ValidationError`

#### Scenario: Validation error when event is invalid
- **WHEN** the user calls `submit_review` with `event: "invalid"`
- **THEN** the system SHALL throw a `ValidationError`

#### Scenario: Old line comment
- **WHEN** the user calls `submit_review` with `comments: [{path: "a.ts", body: "old code", old_line: 8}]`
- **THEN** the system SHALL set `old_line_num: 8` (which Gitea interprets as the left side of the diff)

#### Scenario: Not found error
- **WHEN** the PR does not exist
- **THEN** the system SHALL return a tool error with "not found" message

### Requirement: approve_pr remains as wrapper
The system SHALL keep `approve_pr` as a public tool that internally delegates to `submit_review({event: "approve"})`. The external interface of `approve_pr` SHALL NOT change (backward compatible).

#### Scenario: Approve PR via wrapper
- **WHEN** the user calls `approve_pr(owner, repo, number)`
- **THEN** the system SHALL call `submit_review` with `event: "approve"`
- **AND** return the review id

### Requirement: reject_pr remains as wrapper
The system SHALL keep `reject_pr` as a public tool that internally delegates to `submit_review({event: "request_changes", body})`. The external interface of `reject_pr` SHALL NOT change (backward compatible).

#### Scenario: Reject PR via wrapper
- **WHEN** the user calls `reject_pr(owner, repo, number, "Missing tests")`
- **THEN** the system SHALL call `submit_review` with `event: "request_changes"` and `body: "Missing tests"`
- **AND** return the review id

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
