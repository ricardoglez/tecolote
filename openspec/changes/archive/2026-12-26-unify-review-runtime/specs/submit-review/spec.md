## ADDED Requirements

### Requirement: Mutations are not retried on server errors

`submit_review`, `resolve_comment` and `unresolve_comment` (all `POST` against Gitea) SHALL issue a single write request on a 5xx response. They SHALL NOT retry the mutation, because Gitea may have applied it before failing; `429` is the only status retried on mutations, honoring `Retry-After`. `publish_validated_review` is covered by its own `unknown` state: it never retries the POST automatically and reconciles on the next call.

#### Scenario: submit_review does not retry a 500

- **WHEN** `submit_review` POSTs a review and Gitea responds 500
- **THEN** exactly one `POST /repos/{owner}/{repo}/pulls/{number}/reviews` request SHALL be sent
- **AND** the tool SHALL return a typed server error instead of retrying

#### Scenario: submit_review retries a 429

- **WHEN** `submit_review` POSTs a review and Gitea responds 429 with `Retry-After`
- **THEN** the client SHALL retry after that delay, up to 3 attempts in total

#### Scenario: Thread mutations do not retry a 500

- **WHEN** `resolve_comment` POSTs a review comment and Gitea responds 500
- **THEN** exactly one `POST` request SHALL be sent
- **AND** the error SHALL be surfaced without retry
