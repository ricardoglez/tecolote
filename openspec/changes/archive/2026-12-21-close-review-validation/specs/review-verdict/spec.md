## MODIFIED Requirements

### Requirement: Review validation tool

The system SHALL provide `validate_review`, which validates a `Review` JSON against the Review schema and returns the deterministic verdict and event. Unknown `schema_version` SHALL be rejected clearly. Failures summarizing the PR or building the worktree SHALL be tool errors, not rejected promises. Without `worktree_path` it SHALL reconstruct the ReviewPack and check the Review against the real head and pack hash.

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

#### Scenario: Head moved since the review

- **WHEN** the PR head is `B` and the Review declares `head_sha: A`
- **THEN** the tool SHALL return an error result naming `head_sha` and both shas
- **AND** SHALL NOT report the review as valid

#### Scenario: Pack hash does not match the reconstructed pack

- **WHEN** the Review declares a `pack_hash` different from the `pack_hash` of the pack reconstructed for the PR head
- **THEN** the tool SHALL return an error result naming `pack_hash` and both hashes
- **AND** SHALL NOT report the review as valid

## ADDED Requirements

### Requirement: Local validation is not publishable

When `validate_review` is called with `worktree_path`, the result SHALL carry `assurance: "local_only"` and `publishable: false`, because a caller-provided directory cannot prove identity. Identity options (`expected_head_sha`, `expected_pack_hash`) SHALL be ignored in this mode with a `warnings` field. Results from the remote path SHALL NOT carry `assurance`.

#### Scenario: Local worktree result is marked local-only

- **WHEN** the user calls `validate_review` with `worktree_path` and a valid Review
- **THEN** the result SHALL include `assurance: "local_only"` and `publishable: false`
- **AND** SHALL NOT include `assurance` in the remote path

#### Scenario: Identity options ignored locally

- **WHEN** the user passes `expected_head_sha` together with `worktree_path`
- **THEN** the tool SHALL ignore the expected value
- **AND** SHALL include a `warnings` entry saying identity checks do not apply to `worktree_path`
