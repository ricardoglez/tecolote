## MODIFIED Requirements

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
