## MODIFIED Requirements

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
