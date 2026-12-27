## MODIFIED Requirements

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

## ADDED Requirements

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
