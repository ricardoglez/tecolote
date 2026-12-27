## MODIFIED Requirements

### Requirement: Review validation tool

The system SHALL provide `validate_review`, which validates a `Review` JSON object against the Review schema and returns a result with the deterministic verdict and event. An unknown `schema_version` SHALL be rejected with a clear error. A failure while summarizing the pull request or building the worktree SHALL be returned as a tool error, not as a rejected promise.

#### Scenario: Valid review passes validation

- **WHEN** the user calls `validate_review` with a Review JSON whose required fields, severities and origins are valid
- **THEN** the validator SHALL return a valid result
- **AND** include the computed verdict and event from the deterministic gate

#### Scenario: Unknown schema version

- **WHEN** the Review JSON has `schema_version: "99"`
- **THEN** validation SHALL fail with an error naming the unsupported schema version

#### Scenario: Pull request summary failure returns tool error

- **WHEN** the pull request payload lacks the head or base sha that `validate_review` needs to build its worktree
- **THEN** the tool SHALL return an error result with `isError: true` and a message naming the missing summary field
- **AND** the tool handler SHALL NOT reject the promise
