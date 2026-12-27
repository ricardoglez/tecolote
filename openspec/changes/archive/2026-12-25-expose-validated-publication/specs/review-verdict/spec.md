## MODIFIED Requirements

### Requirement: Review validation tool

The system SHALL provide `validate_review`, which validates a `Review` JSON against the Review schema and returns the deterministic verdict and event. Unknown `schema_version` SHALL be rejected clearly. Failures summarizing the PR or building the worktree SHALL be tool errors, not rejected promises. Without `worktree_path` it SHALL reconstruct the ReviewPack for the PR head and check the Review against the real head and matching hashes, passing the v2 context for `schema_version: "2"`.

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

#### Scenario: v2 review validates against the reconstructed v2 pack

- **WHEN** the user calls `validate_review` with a `schema_version: "2"` Review built from the v2 pack of the PR head
- **THEN** the tool SHALL validate it with the v2 context (merge base, diagnostics, expected `source_hash` and `evidence_hash`)
- **AND** SHALL apply the v2 evidence rules

#### Scenario: v2 review with a stale source hash

- **WHEN** the Review declares a `source_hash` different from the reconstructed v2 pack
- **THEN** the tool SHALL return an error result naming `source_hash` and both values
- **AND** SHALL NOT report the review as valid

### Requirement: Review cache by evidence hash

The system SHALL cache a validated review keyed by `owner`, `repo`, `head_sha`, the source identity (`pack_hash` in v1, `source_hash` in v2), `prompt_hash` and `model_id`. A hit SHALL return the stored validated review and rendered Markdown without invoking the LLM or revalidating evidence; a change in `evidence_hash` alone SHALL NOT be a miss. Regeneration requires an explicit force; an entry with another schema version is a miss with its reason.

#### Scenario: Cache hit reuses the stored review

- **WHEN** a review is requested for a key whose `head_sha`, source identity, `prompt_hash` and `model_id` match a stored entry
- **THEN** the system SHALL return the stored validated review and rendered Markdown
- **AND** it SHALL NOT invoke the LLM

#### Scenario: Changed pack or prompt misses the cache

- **WHEN** the source identity (`pack_hash`/`source_hash`), `prompt_hash` or `model_id` differs from the stored entry
- **THEN** the lookup SHALL be a cache miss
- **AND** the system SHALL request a new review generation

#### Scenario: CI transition does not invalidate the entry

- **WHEN** the `evidence_hash` changes while the `source_hash` stays the same
- **THEN** the lookup SHALL still be a hit
- **AND** the stored validated review SHALL be reused

#### Scenario: Explicit force regenerates

- **WHEN** the caller passes the force option for a key that exists in the cache
- **THEN** the system SHALL ignore the stored entry
- **AND** generate and validate a new review

#### Scenario: Schema version mismatch is not reused

- **WHEN** the cached entry has a different `schema_version` than the current validator
- **THEN** the system SHALL treat it as a miss
- **AND** record the schema mismatch reason

### Requirement: No automatic approval

`computeVerdict` SHALL NEVER return `approve` for any input. The validated publication path SHALL reject a request to publish with `approve` as a validation error; `submit_review` is a low-level primitive and keeps its `approve` event. An unknown verdict input SHALL fail validation naming the field. A v1 Review lacking `verdict` SHALL fail validation naming `verdict`; a v2 Review SHALL omit it and the gate computes the verdict.

#### Scenario: publishReview rejects a requested approve event

- **WHEN** `publishReview` is called with `requestedEvent: approve`
- **THEN** it SHALL fail with a validation error
- **AND** no review SHALL be submitted

#### Scenario: Approve event is rejected

- **WHEN** a caller requests `event: approve` for a validated review on the validated publication path
- **THEN** the review flow SHALL reject it with a validation error
- **AND** no review SHALL be submitted

#### Scenario: Missing verdict input is rejected

- **WHEN** a `schema_version: "1"` Review JSON lacks the `verdict` field
- **THEN** validation SHALL fail with an error naming `verdict`

### Requirement: Publication safety gate

The validated publication path (`publish_validated_review`) SHALL build the pack, validate and render the Review before calling the submission client; an invalid Review SHALL NOT be published. The published `event` SHALL be the gate's (`comment` or `request_changes`), never `approve`. The body SHALL be the renderer output plus the idempotency marker appended by the publisher, and inline comments SHALL come from the same validated findings.

#### Scenario: Invalid review is not published

- **WHEN** the Review JSON fails schema or evidence validation
- **THEN** the publication flow SHALL stop before calling `submit_review`
- **AND** report the validation error

#### Scenario: Approve is blocked

- **WHEN** a caller requests `approve` on the validated path
- **THEN** the tool input SHALL reject the field and the gate SHALL never yield `approve`
- **AND** no approval review SHALL be submitted

#### Scenario: Published event matches the gate

- **WHEN** a validated review with a blocker on another author's PR is published
- **THEN** `submit_review` SHALL be called with `event: request_changes`
- **AND** the inline comments SHALL equal the renderer output for that review
- **AND** the body SHALL equal the renderer output plus the publisher's idempotency marker

#### Scenario: v2 publication renders with the pack context

- **WHEN** a validated v2 review is published
- **THEN** rendering SHALL receive the changed files and evidence validations of the v2 pack
- **AND** findings outside the diff SHALL NOT produce inline comments while `old`-side findings anchor with `old_line`

#### Scenario: Low-level submit_review keeps its approve event

- **WHEN** a caller sends `submit_review` with `event: approve`
- **THEN** the tool SHALL publish it as `APPROVED` (primitive path, no gate)
