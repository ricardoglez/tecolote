## ADDED Requirements

### Requirement: Review v2 omits the declared verdict

A `Review` with `schema_version: "2"` SHALL omit `verdict` and SHALL declare `source_hash` and `evidence_hash` instead of `pack_hash`. A `Review` v1 SHALL keep the previous behavior and its declared `verdict` field.

#### Scenario: v2 review must omit the declared verdict

- **WHEN** a `schema_version: "2"` review declares `verdict`
- **THEN** validation SHALL fail naming `verdict`
- **AND** SHALL NOT produce a publishable review

#### Scenario: v1 review keeps previous validation behavior

- **WHEN** a `schema_version: "1"` review is validated
- **THEN** the v2 rules SHALL NOT be applied to it
- **AND** its declared `verdict` SHALL still be accepted

### Requirement: Evidence must anchor the finding

In a v2 review, an `important` finding without valid evidence SHALL be downgraded to `nit`, at least one evidence entry SHALL anchor the finding `path` and its primary `start_line..end_line` range, and a finding outside the diff SHALL NOT produce an inline comment.

#### Scenario: Important finding without valid evidence is downgraded to nit

- **WHEN** a v2 review has an `important` finding whose evidence is invalid or empty
- **THEN** the validated finding SHALL become `nit`
- **AND** it SHALL NOT produce an inline comment

#### Scenario: Evidence must anchor the finding path and range

- **WHEN** a v2 review finding has evidence only on another path or outside its `start_line..end_line` range
- **THEN** validation SHALL fail naming the finding id and the missing anchor

#### Scenario: Finding outside the diff has no inline comment

- **WHEN** a v2 review finding points at a line outside the changed ranges
- **THEN** the rendered review SHALL NOT include an inline comment for it

### Requirement: Tool-backed findings require a matching fingerprint

A v2 `blocker` or `important` finding with `origin: tool` or `origin: policy` SHALL carry a `diagnostic_fingerprint` equal to the `fingerprint` the pack records for a diagnostic with the same `tool`, `rule_id`, `path` and `line`. A finding without a matching fingerprint SHALL fail validation naming the finding id and the fingerprint.

#### Scenario: Tool-backed finding requires a matching diagnostic fingerprint

- **WHEN** a v2 review has an `important` or `blocker` finding with `origin: tool` or `policy` whose `diagnostic_fingerprint` matches no pack diagnostic
- **THEN** validation SHALL fail naming the finding id and the fingerprint

### Requirement: Grouped inline comments by anchor

The renderer SHALL group `blocker` and `important` findings that share `path`, `side` and `start_line` into one inline comment carrying every body in canonical order. A finding with `side: "old"` SHALL NOT collide with a `new`-side finding on the same line. For a v1 review (no `side`) the rendered body and inline comments SHALL stay byte-identical to the previous output.

#### Scenario: Two blockers on the same line produce one inline comment

- **WHEN** a review has two `blocker` findings on the same `path` and `start_line`
- **THEN** the renderer SHALL emit one inline comment containing both bodies in canonical order

#### Scenario: Old and new sides do not collide

- **WHEN** a review has findings on the same `path` and line, one with `side: "new"` and one with `side: "old"`
- **THEN** the renderer SHALL emit two separate inline comments

#### Scenario: v1 render output is unchanged

- **WHEN** the same v1 review is rendered before and after grouping
- **THEN** both Markdown bodies and inline comment lists SHALL be byte-identical

## MODIFIED Requirements

### Requirement: Review schema required fields

The `Review` JSON SHALL contain `schema_version`, `head_sha`, `pack_hash`, `findings` and `verdict`. Each finding SHALL declare `id`, `severity`, `category`, `origin`, `path`, `start_line`, `summary` and `evidence`, with optional `rule_id`, `end_line`, `impact` and `fix`. A missing or invalid top-level or finding field SHALL return a validation error naming the field and SHALL NOT produce a publishable review. A `schema_version: "2"` review SHALL omit `verdict` and SHALL carry `source_hash` and `evidence_hash` instead of `pack_hash`.

#### Scenario: Missing required top-level field
- **WHEN** the Review JSON lacks `pack_hash`
- **THEN** validation SHALL fail with an error naming `pack_hash`
- **AND** no publishable review SHALL be produced

### Requirement: Evidence verification against the head

The validator SHALL verify every evidence entry against its side's tree: for `side: "new"` (the default, and the only side in v1) `path` SHALL exist in the head worktree and `content_sha256` SHALL match the head file content. For a v2 review, evidence with `side: "old"` SHALL be resolved against the merge-base tree instead of the head, and `content_sha256` SHALL match the merge-base blob. On the resolved tree, `line` and optional `end_line` SHALL be within file bounds and the normalized `quote` SHALL match the cited line range. Evidence with a nonexistent path on its tree, an out-of-range line, a mismatched quote or a mismatched hash SHALL be marked invalid with the reason.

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
- **WHEN** a `side: "new"` evidence entry cites a path that does not exist in the head worktree
- **THEN** the evidence entry SHALL be marked invalid with a missing-path reason

#### Scenario: Deleted file evidence is verified on the old side

- **WHEN** a v2 evidence entry cites a deleted file with `side: "old"`
- **THEN** the quote and `content_sha256` SHALL be verified against the merge-base blob
- **AND** the entry SHALL be marked valid when they match

### Requirement: No automatic approval

`computeVerdict` SHALL NEVER return `approve` for any input. A request to publish with `approve` SHALL be rejected as a validation error. An unknown verdict input SHALL fail validation naming the field. A `schema_version: "1"` Review lacking `verdict` SHALL fail validation naming `verdict`. A `schema_version: "2"` Review SHALL omit `verdict` (validation fails if it declares one) and the gate SHALL compute the verdict.

#### Scenario: Approve event is rejected
- **WHEN** a caller requests `event: approve` for a validated review
- **THEN** the review flow SHALL reject it with a validation error
- **AND** no review SHALL be submitted

#### Scenario: Missing verdict input is rejected
- **WHEN** a `schema_version: "1"` Review JSON lacks the `verdict` field
- **THEN** validation SHALL fail with an error naming `verdict`

### Requirement: Deterministic Markdown renderer

The system SHALL render the review Markdown body and inline comments from the validated Review JSON only. Findings SHALL be ordered by `path`, `start_line`, `rule_id` then `id`; inline comments SHALL be emitted only for `blocker` and `important` findings and SHALL carry anchored `path`, `line` and body. Rendering the same Review JSON twice SHALL produce byte-identical Markdown. Inline comments sharing `path`, `side` and `start_line` SHALL be grouped into one comment.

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

#### Scenario: Inline comments on the same anchor are grouped
- **WHEN** two `blocker` findings share `path`, `side` and `start_line`
- **THEN** the renderer SHALL emit a single inline comment with both bodies
