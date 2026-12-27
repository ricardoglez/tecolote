# review-verdict Specification

## Purpose
Validación y cierre determinista de una review de tecolote: un `Review` JSON con findings y
evidencia verificable contra el head, un gate puro verdict→event que nunca aprueba, un renderer
Markdown estable y caché por hash para que el mismo `head.sha` produzca la misma review publicada.

## Requirements

### Requirement: Review validation tool

The system SHALL provide `validate_review`, which validates a `Review` JSON against the Review schema and returns the deterministic verdict and event. Unknown `schema_version` SHALL be rejected clearly. PR-summary or worktree failures SHALL be tool errors, not rejected promises. Without `worktree_path` it SHALL rebuild the ReviewPack of the head, check the Review's head and hashes against it (v2 context for `schema_version: "2"`) and apply the pack health rule.

#### Scenario: Valid review passes validation

- **WHEN** the user calls `validate_review` with a Review JSON whose required fields, severities and origins are valid and the pack has no unacknowledged health fact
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

#### Scenario: Pack health facts are enforced when the pack is present

- **WHEN** `validate_review` reconstructs the pack and the pack has an `attention|blocking` fact
- **THEN** the validator SHALL apply the pack health acknowledgment rule to the Review
- **AND** without an adequate finding it SHALL report `health_unacknowledged:<fact.id>` and `valid: false`

### Requirement: Review schema required fields

A `Review` JSON SHALL contain `schema_version`, `head_sha`, `findings` and (v1) `pack_hash`/`verdict`; each finding declares `id`, `severity`, `category`, `origin`, `path`, `start_line`, `summary`, `evidence` and optional `rule_id`, `end_line`, `impact`, `fix`. A missing or invalid field SHALL fail validation naming it and produce no publishable review. A `schema_version: "2"` review SHALL omit `verdict` and carry `source_hash`/`evidence_hash`.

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

The validator SHALL verify every evidence entry against its side's tree: `new` (the default and the only v1 side) against the head, `old` (v2) against the merge-base blob. On that tree, `path` SHALL exist, `content_sha256` SHALL match the file, `line`/`end_line` SHALL be in bounds and the normalized `quote` SHALL match; failures mark the entry invalid with the reason.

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

`computeVerdict` SHALL NEVER return `approve` for any input. The validated publication path SHALL reject a request to publish with `approve` as a validation error; `submit_review` is a low-level primitive and keeps its `approve` event. An unknown verdict input SHALL fail validation naming the field. A v1 Review lacking `verdict` SHALL fail validation naming `verdict`; a v2 Review SHALL omit it and the gate computes the verdict.

#### Scenario: Approve event is rejected

- **WHEN** a caller requests `event: approve` for a validated review on the validated publication path
- **THEN** the review flow SHALL reject it with a validation error
- **AND** no review SHALL be submitted

#### Scenario: publishReview rejects a requested approve event

- **WHEN** `publishReview` is called with `requestedEvent: approve`
- **THEN** it SHALL fail with a validation error
- **AND** no review SHALL be submitted

#### Scenario: Low-level submit_review keeps its approve event

- **WHEN** a caller sends `submit_review` with `event: approve`
- **THEN** the tool SHALL publish it as `APPROVED` (primitive path, no gate)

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

### Requirement: Required renderer sections

The rendered body SHALL include the sections Resumen, Verificación, Hallazgos, Arquitectura / system design and No revisado. Sections SHALL appear in that fixed order and SHALL NOT depend on the LLM's prose. The renderer SHALL NOT render an OpenSpec requirements matrix; pack requirements remain reviewer evidence only.

#### Scenario: Requirements section is never rendered
- **WHEN** the validated review has no OpenSpec requirements in its pack
- **THEN** the rendered body SHALL omit any requirements section
- **AND** it SHALL include the other required sections

#### Scenario: Requirements are not rendered in the body
- **WHEN** the validated review has a pack with OpenSpec requirements
- **THEN** the rendered body SHALL NOT include a Matriz de requisitos section
- **AND** it SHALL include the other required sections in the fixed order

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

### Requirement: Review status seal

The rendered body SHALL end with a status seal (a Markdown image after `---`, after the last required section) derived from the validated `verdict.value`: `looks_good` → green `seal-looks-good.svg`; `looks_good_with_notes` → blue `seal-looks-good-with-notes.svg`; `changes_required` → red `seal-changes-required.svg`. Its `alt` SHALL carry the verdict, its meaning and the reviewed `head_sha`. The seal SHALL be deterministic and SHALL NOT change sections, order, inline comments, gate or validation.

#### Scenario: Clean review ends with the green seal
- **WHEN** a validated review has `verdict.value: "looks_good"`
- **THEN** the rendered body SHALL end with a Markdown image of `seal-looks-good.svg` after a `---` separator
- **AND** its alt text SHALL identify `looks_good` as having no findings

#### Scenario: Notes review ends with the blue seal
- **WHEN** a validated review has `verdict.value: "looks_good_with_notes"`
- **THEN** the rendered body SHALL end with a Markdown image of `seal-looks-good-with-notes.svg`
- **AND** its alt text SHALL identify `looks_good_with_notes` as having notes

#### Scenario: Changes-required review ends with the red seal
- **WHEN** a validated review has `verdict.value: "changes_required"`
- **THEN** the rendered body SHALL end with a Markdown image of `seal-changes-required.svg`
- **AND** its alt text SHALL identify `changes_required` as requiring changes

#### Scenario: Seal alt includes the reviewed commit
- **WHEN** a validated review has `head_sha: "<sha>"`
- **THEN** the seal image alt text SHALL contain that `<sha>`
- **AND** the alt text SHALL include the verdict and its meaning

#### Scenario: Seal does not alter the rest of the rendered review
- **WHEN** the same validated review is rendered twice
- **THEN** both bodies, including the seal, SHALL be byte-identical
- **AND** the fixed sections SHALL remain in their required order before the seal and inline comments SHALL be unchanged

### Requirement: Review status seal assets

Each referenced seal file (`seal-looks-good.svg`, `seal-looks-good-with-notes.svg`, `seal-changes-required.svg`) SHALL exist under `assets/` as an SVG containing the tecolote owl logo and the green, blue or red tone of its verdict.

#### Scenario: Seal assets exist with the tecolote logo and their own tone
- **WHEN** the renderer references `seal-looks-good.svg`, `seal-looks-good-with-notes.svg` and `seal-changes-required.svg`
- **THEN** each file SHALL exist under `assets/`, include an SVG `<path>` of the tecolote owl and use its green, blue or red background respectively

### Requirement: Review status seal base URL

The default seal base URL SHALL point to the canonical repository's assets at the release tag matching the package version (`v<version>`). A `sealBaseUrl` render option SHALL override that base URL (trailing slashes normalized), and `publishReview` SHALL resolve it from `TECOLOTE_SEAL_BASE_URL` when the option is absent. The renderer SHALL stay a pure function of the validated review plus that explicit option.

#### Scenario: Default seal URL uses the package version tag
- **WHEN** no `sealBaseUrl` option is provided and a review is rendered
- **THEN** the seal image URL SHALL use `https://raw.githubusercontent.com/ricardoglez/tecolote/v<version>/assets/<seal>.svg` where `<version>` is the package version

#### Scenario: Option override serves seals from a self-hosted copy
- **WHEN** `sealBaseUrl` points to another base URL
- **THEN** the rendered seal image URL SHALL use that base URL with trailing slashes removed
- **AND** the rendered body SHALL remain byte-identical for repeated renders with the same option

#### Scenario: Renderer purity is not affected by the environment
- **WHEN** `TECOLOTE_SEAL_BASE_URL` is set but `renderReview` is called without `sealBaseUrl`
- **THEN** the rendered body SHALL use the default versioned seal URL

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

### Requirement: Pack health signals

`computePackHealth(pack)` SHALL derive deterministic facts (id, origin, level): `ci.failure` (`failure|error`) blocking/ci; `ci.pending`, `ci.no_checks`, `ci.unavailable` attention/ci; `specs.failed` (`exit_code` ≠ 0) blocking/spec; `specs.unavailable` (unavailable/`ran` con `exit_code` null) attention/spec; `policy.invalid` attention/policy; `analyzers.degraded` (`timed_out|parse_failed|unavailable`) attention/tool; `limits.truncated` attention/agent. No facts ⇒ ok; blocking>attention>ok.

#### Scenario: Healthy pack yields no facts

- **WHEN** the pack has CI `success`, specs valid, policy valid or missing, every analyzer `ran` or `skipped`, and no truncation
- **THEN** `computePackHealth` SHALL return `level: ok` with an empty `facts` list

#### Scenario: Blocking facts take precedence

- **WHEN** the pack has `ci.failure` (or `specs.failed`) together with any `attention` fact such as `limits.truncated`
- **THEN** `level` SHALL be `blocking`
- **AND** `facts` SHALL list every fact in the fixed order of the signal table

#### Scenario: Degraded analyzers are an attention fact

- **WHEN** any analyzer coverage is `timed_out`, `parse_failed` or `unavailable`
- **THEN** `facts` SHALL include `analyzers.degraded` with level `attention` and `required_origin: tool`

#### Scenario: Health is deterministic and pure

- **WHEN** `computePackHealth` is called twice with the same pack
- **THEN** both calls SHALL return equal objects
- **AND** no I/O or clock SHALL be used

### Requirement: Pack health acknowledgment

With `options.pack`, validation SHALL require every `attention|blocking` fact to be acknowledged: `attention` by any finding with the fact's `required_origin`; `blocking` by a `blocker` or `important` finding of that origin. Missing ⇒ error `health_unacknowledged:<fact.id>` and `valid: false`; a cached review SHALL also satisfy the rule against the current pack. `health.relax:<fact.id>` in `policy.rules` relaxes only `attention` facts, never `blocking`. Without a pack the rule SHALL NOT apply.

#### Scenario: Unacknowledged blocking CI is rejected

- **WHEN** the pack has `ci.failure` and the Review has no finding with `origin: ci`
- **THEN** validation SHALL fail with `health_unacknowledged:ci.failure`
- **AND** no publication SHALL happen

#### Scenario: Acknowledged blocking CI validates and changes the verdict

- **WHEN** the pack has `ci.failure` and the Review has a `blocker` or `important` finding with `origin: ci`
- **THEN** validation SHALL pass the health rule
- **AND** the gate SHALL produce `changes_required` / `request_changes`

#### Scenario: Pending CI needs only an attention acknowledgment

- **WHEN** the pack has `ci.pending` and the Review has a `nit` finding with `origin: ci`
- **THEN** validation SHALL accept the acknowledgment
- **AND** without that finding validation SHALL fail with `health_unacknowledged:ci.pending`

#### Scenario: Timed-out specs validation is not ok

- **WHEN** the pack has `specs.status: ran` with `validation.exit_code: null` (the validate process died by signal/timeout)
- **THEN** `computePackHealth` SHALL report `specs.unavailable` at level `attention`
- **AND** the pack SHALL NOT be treated as healthy

#### Scenario: Specs unavailable is attention, not a hard veto

- **WHEN** the pack has `specs.unavailable` and the Review has a `nit` finding with `origin: spec`
- **THEN** validation SHALL accept the acknowledgment
- **AND** without it validation SHALL fail with `health_unacknowledged:specs.unavailable`

#### Scenario: Policy, analyzer and truncation facts map to their origins

- **WHEN** the pack has `policy.invalid`, `analyzers.degraded` or `limits.truncated`
- **THEN** the Review SHALL acknowledge them with findings of origin `policy`, `tool` and `agent` respectively
- **AND** a missing acknowledgment SHALL yield `health_unacknowledged:<fact.id>`

#### Scenario: Policy can relax attention facts only

- **WHEN** `policy.rules` contains `health.relax:ci.pending` and the pack has `ci.pending`
- **THEN** the fact SHALL NOT require acknowledgment
- **AND** `health.relax:ci.failure` SHALL be ignored so a `ci.failure` fact still requires acknowledgment

#### Scenario: Local validation is exempt

- **WHEN** `validateReview` runs without a pack (local `worktree_path` validation)
- **THEN** the health acknowledgment rule SHALL NOT apply
- **AND** the result SHALL stay `publishable: false`

#### Scenario: Gate and v1 renderer stay untouched

- **WHEN** the health rule is added
- **THEN** `computeVerdict` SHALL keep its signature and three verdicts without seeing the pack
- **AND** a v1 review SHALL render byte-identically to before

### Requirement: Shared review context per head

The remote review path SHALL acquire its worktree through a shared `ReviewContext` keyed by
`(owner, repo, head_sha, base_sha)`: concurrent calls for the same key SHALL share one clone, and
pack plus `validate_review` in one run SHALL clone once. Callers SHALL hold a lease with an
idempotent `dispose()`; the worktree SHALL be removed when the last lease is disposed (in
`finally`).

#### Scenario: Concurrent calls for the same head clone once

- **WHEN** two review operations acquire `(owner, repo, head_sha, base_sha)` simultaneously
- **THEN** the git runner SHALL perform exactly one `git clone`
- **AND** both callers SHALL receive the same worktree

#### Scenario: Pack plus validate in one run clones once

- **WHEN** the pipeline builds the pack and then validates a Review for the same head
- **THEN** the repository SHALL be cloned once for the whole run

#### Scenario: Cleanup runs on failure and dispose is idempotent

- **WHEN** the last lease for a context is released after a failure (or `dispose()` is called twice)
- **THEN** the worktree SHALL be removed before the call ends
- **AND** a second `dispose()` SHALL be a no-op
- **AND** a lease released while another caller still holds one SHALL NOT remove the shared worktree

#### Scenario: Different heads do not share a worktree

- **WHEN** two operations target different `head_sha` values of the same pull request
- **THEN** each SHALL get its own worktree and none SHALL observe the other's checkout

#### Scenario: A retargeted pull request does not share a worktree across base shas

- **WHEN** two operations target the same `head_sha` with different `base_sha` values (e.g. a pull request retargeted to another base branch)
- **THEN** each SHALL get its own worktree with its own merge-base
- **AND** neither SHALL reuse a merge-base computed against the other base
