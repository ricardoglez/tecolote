# review-verdict

## Purpose

Validación y cierre determinista de una review de tecolote: un `Review` JSON con findings y
evidencia verificable contra el head, un gate puro verdict→event que nunca aprueba, un renderer
Markdown estable y caché por hash para que el mismo `head.sha` produzca la misma review publicada.

## ADDED Requirements

### Requirement: Review validation tool

The system SHALL provide `validate_review`, which validates a `Review` JSON object against the Review schema and returns a result with the deterministic verdict and event. An unknown `schema_version` SHALL be rejected with a clear error.

#### Scenario: Valid review passes validation
- **WHEN** the user calls `validate_review` with a Review JSON whose required fields, severities and origins are valid
- **THEN** the validator SHALL return a valid result
- **AND** include the computed verdict and event from the deterministic gate

#### Scenario: Unknown schema version
- **WHEN** the Review JSON has `schema_version: "99"`
- **THEN** validation SHALL fail with an error naming the unsupported schema version

### Requirement: Review schema required fields

The `Review` JSON SHALL contain `schema_version`, `head_sha`, `pack_hash`, `findings` and `verdict`. Each finding SHALL declare `id`, `severity`, `category`, `origin`, `path`, `start_line`, `summary` and `evidence`, with optional `rule_id`, `end_line`, `impact` and `fix`. A missing or invalid top-level or finding field SHALL return a validation error naming the field and SHALL NOT produce a publishable review.

#### Scenario: Missing required top-level field
- **WHEN** the Review JSON lacks `pack_hash`
- **THEN** validation SHALL fail with an error naming `pack_hash`
- **AND** no publishable review SHALL be produced

### Requirement: Finding enums and required fields

Finding `severity` SHALL be one of `blocker`, `important` or `nit`; `origin` SHALL be one of `tool`, `policy`, `spec`, `ci` or `agent`; `id`, `path`, `start_line` and `summary` SHALL be non-empty. A finding with an invalid severity, an invalid origin, an empty summary or an empty path SHALL be rejected by validation with an error naming the offending field and finding id. Duplicate finding ids in the same review SHALL be rejected.

#### Scenario: Invalid severity rejected
- **WHEN** a finding declares `severity: "critical"` on a review for `_review`
- **THEN** validation SHALL fail with an error naming the finding id and `severity`

#### Scenario: Invalid origin rejected
- **WHEN** a finding declares `origin: "llm"`
- **THEN** validation SHALL fail with an error naming the finding id and `origin`

#### Scenario: Empty required finding fields rejected
- **WHEN** a finding has an empty `summary` or empty `path`
- **THEN** validation SHALL fail with an error naming the finding id and the empty field

#### Scenario: Duplicate finding ids rejected
- **WHEN** two findings in the same review share the same `id`
- **THEN** validation SHALL fail with an error naming the duplicated id

### Requirement: Evidence verification against the head

The validator SHALL verify every evidence entry against the reviewed head: `path` SHALL exist in the head worktree, `line` and optional `end_line` SHALL be within file bounds, the normalized `quote` SHALL match the cited line range, and `content_sha256` SHALL match the head file content. Evidence with a nonexistent path, an out-of-range line, a mismatched quote or a mismatched hash SHALL be marked invalid with the reason.

#### Scenario: Valid evidence passes
- **WHEN** an evidence entry cites an existing file, an in-range line, the exact quote and the matching content hash of the head file
- **THEN** the evidence entry SHALL be marked valid

#### Scenario: Out-of-range line rejected
- **WHEN** an evidence entry cites a line number greater than the file's line count
- **THEN** the evidence entry SHALL be marked invalid with a line-bounds reason

#### Scenario: Quote or hash mismatch rejected
- **WHEN** an evidence entry's quote does not match the cited line content or its `content_sha256` does not match the head file
- **THEN** the evidence entry SHALL be marked invalid with a mismatch reason

#### Scenario: Nonexistent path rejected
- **WHEN** an evidence entry cites a path that does not exist in the head worktree
- **THEN** the evidence entry SHALL be marked invalid with a missing-path reason

### Requirement: Severity downgrade and tool-backed blockers

An `agent`-origin `blocker` with no valid evidence entry SHALL be downgraded to `important` and the reason SHALL be recorded in the validation report instead of remaining a blocker. A `tool`, `policy`, `spec` or `ci`-origin `blocker` SHALL require a non-empty `rule_id` and at least one verified evidence entry; missing either SHALL fail validation and SHALL NOT produce a publishable review.

#### Scenario: Agent blocker without valid evidence is downgraded
- **WHEN** an `agent` finding with severity `blocker` has all its evidence marked invalid or has an empty evidence array
- **THEN** the validated review SHALL change its severity to `important`
- **AND** the validation report SHALL record the downgrade reason

#### Scenario: Tool-backed blocker requires rule id and evidence
- **WHEN** a `tool`-origin finding is a `blocker` but has an empty `rule_id` or no verified evidence entry
- **THEN** validation SHALL fail with an error naming the finding id and the missing requirement

#### Scenario: Valid tool-backed blocker remains a blocker
- **WHEN** a `tool`-origin finding is a `blocker` with a non-empty `rule_id` and at least one verified evidence entry
- **THEN** it SHALL remain a `blocker` in the validated review

### Requirement: Blocker verdict mapping

The system SHALL compute `verdict` and `event` with a pure function `computeVerdict(findings, author, publisher)`. A `blocker` with author not equal to publisher SHALL produce `changes_required` and `request_changes`; a `blocker` with author equal to publisher SHALL produce `changes_required` and `comment`.

#### Scenario: Blocker on someone else's PR requests changes
- **WHEN** the validated findings contain at least one `blocker`, the PR author is `octo` and the publisher is `tecolote-review`
- **THEN** the gate SHALL return `verdict: changes_required` and `event: request_changes`

#### Scenario: Blocker on the reviewer's own PR is a comment
- **WHEN** the validated findings contain a `blocker` and the PR author is `tecolote-review`
- **THEN** the gate SHALL return `verdict: changes_required` and `event: comment`
- **AND** it SHALL NOT request changes against the publisher account

### Requirement: Non-blocking verdict mapping

A review with no `blocker` and at least one `important` finding SHALL produce `looks_good_with_notes` and `comment`; a review with only `nit` findings or no findings SHALL produce `looks_good` and `comment`. A review containing an unknown severity SHALL fail validation before mapping.

#### Scenario: Only important findings produce notes
- **WHEN** the validated findings have no blockers and at least one `important` finding
- **THEN** the gate SHALL return `verdict: looks_good_with_notes` and `event: comment`

#### Scenario: Clean review produces looks good with comment
- **WHEN** the validated findings are empty or contain only `nit` findings
- **THEN** the gate SHALL return `verdict: looks_good` and `event: comment`

### Requirement: No automatic approval

`computeVerdict` SHALL NEVER return `approve` for any input. A request to publish with `approve` SHALL be rejected as a validation error. An unknown or missing verdict input SHALL return a validation error naming the field.

#### Scenario: Approve event is rejected
- **WHEN** a caller requests `event: approve` for a validated review
- **THEN** the review flow SHALL reject it with a validation error
- **AND** no review SHALL be submitted

#### Scenario: Missing verdict input is rejected
- **WHEN** the Review JSON lacks the `verdict` field
- **THEN** validation SHALL fail with an error naming `verdict`

### Requirement: Deterministic Markdown renderer

The system SHALL render the review Markdown body and inline comments from the validated Review JSON only. Findings SHALL be ordered by `path`, `start_line`, `rule_id` then `id`; inline comments SHALL be emitted only for `blocker` and `important` findings and SHALL carry anchored `path`, `line` and body. Rendering the same Review JSON twice SHALL produce byte-identical Markdown.

#### Scenario: Same review renders identical Markdown
- **WHEN** the same validated Review JSON is rendered twice
- **THEN** the two Markdown bodies SHALL be byte-identical
- **AND** the two inline comment lists SHALL be identical

#### Scenario: Findings are ordered canonically
- **WHEN** the validated findings are supplied in arbitrary order
- **THEN** the rendered findings SHALL be sorted by `path`, `start_line`, `rule_id` and `id`

#### Scenario: Only blockers and important findings get inline comments
- **WHEN** the validated review contains `blocker`, `important` and `nit` findings
- **THEN** inline comments SHALL be emitted for the blocker and important findings
- **AND** nit findings SHALL appear in the body only

### Requirement: Required renderer sections

The rendered body SHALL include the sections Resumen, Verificación, Hallazgos, Arquitectura / system design and No revisado. The Matriz de requisitos section SHALL be included only when the pack contains OpenSpec requirements. Sections SHALL appear in that fixed order and SHALL NOT depend on the LLM's prose.

#### Scenario: Requirements section is omitted when there are no specs
- **WHEN** the validated review has no OpenSpec requirements in its pack
- **THEN** the rendered body SHALL omit the Matriz de requisitos section
- **AND** it SHALL include the other required sections

### Requirement: Review cache by evidence hash

The system SHALL cache a validated review keyed by `owner`, `repo`, `head_sha`, `pack_hash`, `prompt_hash` and `model_id`. A cache hit SHALL return the stored validated review and rendered Markdown without invoking the LLM; a changed `head_sha`, `pack_hash`, `prompt_hash` or `model_id` SHALL be a cache miss. Regeneration SHALL require an explicit force option; a cache entry with a different schema version SHALL be ignored and reported with the reason.

#### Scenario: Cache hit reuses the stored review
- **WHEN** a review is requested for a key whose `head_sha`, `pack_hash`, `prompt_hash` and `model_id` match a stored entry
- **THEN** the system SHALL return the stored validated review and rendered Markdown
- **AND** it SHALL NOT invoke the LLM

#### Scenario: Changed pack or prompt misses the cache
- **WHEN** the `pack_hash`, `prompt_hash` or `model_id` differs from the stored entry
- **THEN** the lookup SHALL be a cache miss
- **AND** the system SHALL request a new review generation

#### Scenario: Explicit force regenerates
- **WHEN** the caller passes the force option for a key that exists in the cache
- **THEN** the system SHALL ignore the stored entry
- **AND** generate and validate a new review

#### Scenario: Schema version mismatch is not reused
- **WHEN** the cached entry has a different `schema_version` than the current validator
- **THEN** the system SHALL treat it as a miss
- **AND** record the schema mismatch reason

### Requirement: Publication safety gate

The publication flow SHALL validate the Review JSON and render it before calling `submit_review`; an invalid Review SHALL NOT be published. The published `event` SHALL equal the deterministic gate's event and SHALL be only `comment` or `request_changes`; an `approve` event SHALL be rejected by the review flow. The published body SHALL be the renderer output and inline comments SHALL come from the same validated findings.

#### Scenario: Invalid review is not published
- **WHEN** the Review JSON fails schema or evidence validation
- **THEN** the publication flow SHALL stop before calling `submit_review`
- **AND** report the validation error

#### Scenario: Approve is blocked
- **WHEN** the requested review event is `approve`
- **THEN** the review flow SHALL reject it with an error
- **AND** no review SHALL be submitted

#### Scenario: Published event matches the gate
- **WHEN** a validated review with a blocker on another author's PR is published
- **THEN** `submit_review` SHALL be called with `event: request_changes`
- **AND** the body and inline comments SHALL equal the renderer output for that review
