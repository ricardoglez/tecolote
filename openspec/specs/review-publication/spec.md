# review-publication Specification

## Purpose
Camino de publicación validada de tecolote: una sola tool (`publish_validated_review`) que
construye el pack del head en la versión del Review (v1 o v2), valida contra esa identidad y
contexto, deriva el veredicto de la gate pura, renderiza y publica el evento de la gate, con
idempotencia, estados explícitos y reconciliación por marcador. `submit_review` queda como
primitiva de bajo nivel.

## Requirements

### Requirement: Validated publication tool

The system SHALL provide `publish_validated_review({owner, repo, number, review, run_checks?, force?})`. It SHALL build the pack for the Review's `schema_version` (v1 pack for `"1"`, v2 pack for `"2"`), validate with that version's identity and context, compute the gate verdict, render and publish. Its input SHALL NOT accept `event`, `commit_id`, `worktree_path` or `publisher`.

#### Scenario: Invalid review is not published

- **WHEN** the Review JSON fails schema or evidence validation
- **THEN** the tool SHALL return a validation error naming the failing fields
- **AND** `submitReview` SHALL NOT be called

#### Scenario: Extra input fields are rejected

- **WHEN** the caller passes `event`, `commit_id`, `worktree_path` or `publisher`
- **THEN** the input schema SHALL reject the call naming the extra field
- **AND** no pack SHALL be built and no review submitted

#### Scenario: Publisher identity comes from the authenticated token

- **WHEN** the tool publishes a review with blockers and the PR author is (or is not) the Gitea user behind the token
- **THEN** the pipeline SHALL resolve that user (`GET /user`) and pass it to the gate as the publisher
- **AND** the published event SHALL be `comment` only when the PR author equals that user, and `request_changes` otherwise

#### Scenario: v1 review is validated against the v1 pack

- **WHEN** the tool publishes a `schema_version: "1"` Review
- **THEN** it SHALL build the v1 pack and pass its `pack_hash` to the validator
- **AND** a stale `pack_hash` SHALL fail validation naming both hashes with no POST

#### Scenario: Published event comes from the gate

- **WHEN** a valid v2 review with one `blocker` on another author's PR is published
- **THEN** the review SHALL be submitted with `event: request_changes`
- **AND** a review whose gate verdict is `looks_good` SHALL be submitted with `event: comment`
- **AND** `approve` SHALL never be submitted by this path

#### Scenario: Head moved before publishing

- **WHEN** the PR head changes between building the pack and submitting the review
- **THEN** the tool SHALL return `status: stale_head` with a reason naming both shas
- **AND** `submitReview` SHALL NOT be called

#### Scenario: Published v2 body and inlines come from the renderer

- **WHEN** a valid v2 review is published with findings inside and outside the diff and one on the `old` side
- **THEN** the submitted body SHALL equal the renderer output plus the idempotency marker
- **AND** a finding outside the diff SHALL NOT be sent as an inline comment
- **AND** the `old`-side inline SHALL be sent with `old_line`

### Requirement: Publication idempotency and states

Each publication SHALL be keyed by `owner`, `repo`, `head_sha`, the source identity (`pack_hash` v1, `source_hash` v2), the evidence identity (none v1, `evidence_hash` v2), the canonical Review, gate version and body hash; the body ends with `<!-- tecolote-review:<key> -->`. In one server process the key publishes at most once unless `force`; the in-process store lets a restart or concurrent processes publish twice; a 5xx/timeout leaves `unknown`, no auto retry.

#### Scenario: Second publication of the same key is a no-op

- **WHEN** the same key is published again without `force` in the same server process
- **THEN** the tool SHALL return `status: already_published` with the original `review_id`
- **AND** `submitReview` SHALL NOT be called again

#### Scenario: Restart or concurrent processes may duplicate the key

- **WHEN** the same key is published again from another server process or after a restart
- **THEN** the in-process store is empty and the publisher MAY post a second review
- **AND** the marker is only the reconciliation anchor for `unknown` states, not a global dedupe

#### Scenario: Body carries the reconciliation marker

- **WHEN** a review is published
- **THEN** the submitted body SHALL end with `<!-- tecolote-review:<key> -->`
- **AND** the marker SHALL be appended by the publisher, not by the renderer

#### Scenario: Ambiguous POST failure is unknown, never retried blindly

- **WHEN** the review POST answers 5xx or times out
- **THEN** the publication state SHALL be `unknown` with the failure reason
- **AND** the pipeline SHALL NOT retry the POST automatically

#### Scenario: Reconciliation finds the published review

- **WHEN** a publication is `unknown` and the PR reviews carry a body with the same marker
- **THEN** reconciliation SHALL mark the key `submitted` with that review id
- **AND** `submitReview` SHALL NOT be called

#### Scenario: Reconciliation confirms absence and retries once

- **WHEN** a publication is `unknown` and no PR review body carries the marker
- **THEN** the key SHALL go back to `ready` and the publication flow SHALL run again
- **AND** if the reconciliation read fails, the state SHALL stay `unknown` with no POST

#### Scenario: Force bypasses idempotency

- **WHEN** the caller passes `force: true` for an already published key
- **THEN** the flow SHALL skip the stored entry and reconciliation
- **AND** publish a new review

### Requirement: Validated review cache consumption

The pipeline SHALL look up the review cache by `owner`, `repo`, `head_sha`, source identity (`pack_hash`/`source_hash`), `prompt_hash` and `model_id`. A hit SHALL reuse that validated review without revalidating evidence or the LLM (verification prose frozen to the source); a changed `evidence_hash` SHALL add `evidence_changed` to `reasons` and warn in the description. A hit SHALL be discarded unless the cached findings acknowledge the current pack health; `force` SHALL ignore the cache.

#### Scenario: CI change still reuses the validated review

- **WHEN** the cache holds a validated review for a `source_hash`, the pipeline runs for the same `source_hash` with a different `evidence_hash`, and the cached findings acknowledge the current pack health
- **THEN** the lookup SHALL be a hit and the stored validated review SHALL be reused
- **AND** no LLM call or evidence revalidation SHALL run
- **AND** `reasons` SHALL include `evidence_changed`
- **AND** the tool description SHALL warn that the verification prose stays frozen with the source identity

#### Scenario: Unacknowledged pack health discards the hit

- **WHEN** the cache holds a validated review whose findings do not acknowledge an `attention|blocking` fact of the current pack (e.g. `ci.failure`)
- **THEN** the hit SHALL be discarded and the Review validated normally
- **AND** the publication SHALL fail with `health_unacknowledged:<fact.id>` and no POST

#### Scenario: Entry from another schema version is a miss

- **WHEN** the cached entry has a `schema_version` different from the review being processed
- **THEN** the lookup SHALL be a miss with reason `schema_version_mismatch`

#### Scenario: Force ignores the cache

- **WHEN** the caller passes `force: true`
- **THEN** the cache lookup SHALL be a miss with reason `force`
