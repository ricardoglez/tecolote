## MODIFIED Requirements

### Requirement: Publication idempotency and states

Each publication SHALL be keyed by `owner`, `repo`, `head_sha`, the source identity (`pack_hash` v1, `source_hash` v2), the evidence identity (none v1, `evidence_hash` v2), the canonical Review, gate version and body hash; the body ends with `<!-- tecolote-review:<key> -->`. In one server process the key publishes at most once unless `force`; with a durable store configured (`TECOLOTE_PUBLICATION_STORE`), stored states SHALL survive restarts, a `submitting` entry recovered from disk SHALL be treated as `unknown` and reconciled by marker before any POST, and a corrupt or unknown-version store file SHALL fail closed; without the durable store a restart or another process MAY publish the key twice. A 5xx/timeout leaves `unknown`, no auto retry.

#### Scenario: Second publication of the same key is a no-op

- **WHEN** the same key is published again without `force` in the same server process
- **THEN** the tool SHALL return `status: already_published` with the original `review_id`
- **AND** `submitReview` SHALL NOT be called again

#### Scenario: Restart or concurrent processes may duplicate the key

- **WHEN** the durable store is not configured and the same key is published again from another server process or after a restart
- **THEN** the in-process store is empty and the publisher MAY post a second review
- **AND** the marker is only the reconciliation anchor for `unknown` states, not a global dedupe

#### Scenario: Durable store keeps states across a restart

- **WHEN** a durable store is configured and a key reaches `submitted` or `unknown`, and the process restarts with the same store file
- **THEN** a later publication of that key SHALL see the stored state
- **AND** `submitted` SHALL return `status: already_published` with the stored `review_id` and no POST
- **AND** `unknown` SHALL be reconciled by marker before any POST

#### Scenario: In-flight publication recovered after a crash is reconciled, never duplicated

- **WHEN** a durable store file holds a `submitting` entry (the previous process stopped between `begin` and `complete`) and the same Publication runs again after the restart
- **THEN** the recovered entry SHALL be read as `unknown` with a recovery reason
- **AND** if a PR review body carries the key's marker the publication SHALL be `submitted` with that `review_id` and `submitReview` SHALL NOT be called
- **AND** if absence is confirmed the key SHALL return to `ready` and post exactly once

#### Scenario: Corrupt or unknown-version durable store fails closed

- **WHEN** the durable store file is not valid JSON, has an unexpected shape or a `version` other than `1`
- **THEN** creating the store SHALL throw a typed validation error naming the file and the reason
- **AND** no publication SHALL proceed and the file SHALL NOT be overwritten or emptied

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
