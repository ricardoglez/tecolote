## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Typed submit_review result

`submit_review` SHALL return a JSON payload with `id` (number), `state` (`ReviewState`), `html_url` (string) and `comments` (number of inline comments sent), and the shape SHALL be described by a `SubmitReviewPayload` type in `src/types/tools/submit-review.types.ts` referenced by the tool (the MCP result type keeps extending `McpResult`).

#### Scenario: Typed payload shape

- **WHEN** the user calls `submit_review` with `event: "comment"` and one inline comment
- **THEN** the returned JSON payload SHALL contain `id`, `state`, `html_url` and `comments: 1`
- **AND** the `SubmitReviewPayload` type SHALL name those four fields with their types
