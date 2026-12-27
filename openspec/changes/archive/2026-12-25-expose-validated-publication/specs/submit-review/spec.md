## ADDED Requirements

### Requirement: submit_review is a low-level primitive

`submit_review` SHALL post the review as given: it SHALL NOT validate the Review JSON, run the deterministic gate or derive the event. Its `approve` event SHALL stay and `approve_pr`/`reject_pr` SHALL keep delegating to it. The validated path is `publish_validated_review`.

#### Scenario: submit_review posts the requested event verbatim

- **WHEN** the caller submits a review with `event: request_changes` and arbitrary comments
- **THEN** `submit_review` SHALL post that event and those comments
- **AND** SHALL NOT run validation or the deterministic gate

#### Scenario: approve remains available on the primitive

- **WHEN** the caller submits `submit_review` with `event: approve`
- **THEN** it SHALL post `APPROVED` as before
- **AND** the tool description SHALL say it is low-level and does not run the deterministic review gate
