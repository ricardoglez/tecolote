# submit-review (delta)

## MODIFIED Requirements

### Requirement: Submit a pull request review

The system SHALL provide a tool `submit_review` that creates a Pull Request Review in Gitea. The tool SHALL support submitting a review with an approval event, a request for changes, or a comment-only review, along with an optional summary body and optional inline code comments. The `event` field SHALL use the `ReviewEvent` enum and the response `state` SHALL use the `ReviewState` enum. Each inline comment SHALL be anchored with Gitea's `new_position` (new side of the diff) or `old_position` (old side) fields, and a comment that declares neither SHALL be rejected by the input schema.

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

#### Scenario: Not found error
- **WHEN** the PR does not exist
- **THEN** the system SHALL return a tool error with "not found" message
