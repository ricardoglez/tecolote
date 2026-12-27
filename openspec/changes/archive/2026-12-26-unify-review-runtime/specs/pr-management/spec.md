## MODIFIED Requirements

### Requirement: Error handling

The system SHALL translate Gitea API HTTP errors into human-readable, actionable error messages. The system SHALL retry `429` (rate limit) on any method and `5xx` only on read methods (`GET`), with exponential backoff up to 3 attempts; it SHALL honor a `Retry-After` response header when present. The system SHALL NOT retry `5xx` responses to `POST` or `PATCH`: a mutation that returned a server error is surfaced as-is because it may have been applied.

#### Scenario: Rate limited

- **WHEN** Gitea returns a 429 status
- **THEN** the system retries up to 3 times with exponential backoff, and if still rate limited, returns a message with the retry-after duration

#### Scenario: Rate limited on a mutation honors Retry-After

- **WHEN** a `PATCH` request receives 429 with a `Retry-After` header
- **THEN** the system retries after the delay indicated by `Retry-After` (instead of the fixed backoff)
- **AND** retries up to 3 attempts in total

#### Scenario: Server error on a read is retried

- **WHEN** a `GET` request receives a 5xx status
- **THEN** the system retries up to 3 attempts

#### Scenario: Server error on a mutation is not retried

- **WHEN** a `POST` or `PATCH` request receives a 5xx status
- **THEN** the system SHALL perform exactly one request and surface the typed error
- **AND** SHALL NOT retry

#### Scenario: Permission denied

- **WHEN** Gitea returns a 403 status
- **THEN** the system returns "You do not have permission to perform this action." followed by the reason Gitea sent (for example the missing token scope)
- **AND** the message MUST NOT claim that the token is invalid or expired: a 403 means the token is valid but lacks a permission

#### Scenario: Network timeout

- **WHEN** a request to Gitea times out
- **THEN** the system returns "Request to Gitea at {url} timed out after {timeout}s."
