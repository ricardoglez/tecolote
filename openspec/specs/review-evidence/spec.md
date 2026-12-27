# review-evidence Specification

## Purpose
Consulta acotada de la evidencia exacta de un snapshot de PR (rango de líneas, lado
`new`/`old`, identidad del snapshot) y la identidad del fingerprint de diagnóstico que ata un
finding de herramienta a su diagnóstico del pack.

## Requirements

### Requirement: Bounded evidence query tool

The system SHALL provide a read-only `get_review_evidence` tool that returns the exact lines of a snapshot for bounded ranges. It SHALL accept `owner`, `repo`, `number`, `requests` (1 to 50 entries with `path`, `line`, optional `end_line` and `side` of `new` or `old`) and optional `expected_head_sha` and `expected_source_hash`. The response SHALL carry the snapshot identity `head_sha`, `merge_base` and `source_hash`. The tool SHALL NOT return more than the requested bounded range.

#### Scenario: New-side range is returned with snapshot identity

- **WHEN** the user requests `{path: "src/a.ts", side: "new", line: 10, end_line: 12}`
- **THEN** the entry SHALL return the quoted lines, `content_sha256` of the head file and the snapshot `head_sha` and `source_hash`

#### Scenario: Old-side evidence answers against the merge-base

- **WHEN** the user requests `side: "old"` for a file deleted at the head
- **THEN** the entry SHALL return the quoted lines and `content_sha256` of the merge-base blob

#### Scenario: Only the requested range is returned

- **WHEN** a request omits `end_line`
- **THEN** the tool SHALL return only the single requested line
- **AND** SHALL NOT return the remaining file content

### Requirement: Evidence request bounds and identity

Each request SHALL return `path`, `side`, `line`, `end_line`, `quote` and `content_sha256`. A request path SHALL be relative and free of `..`. More than 50 requests or a range longer than 400 lines SHALL be rejected with a validation error. An `expected_head_sha` or `expected_source_hash` that differs from the reconstructed snapshot SHALL return an error naming the field and both values.

#### Scenario: Unsafe path is rejected

- **WHEN** a request path is absolute or contains `..`
- **THEN** the tool SHALL return a validation error naming the path
- **AND** SHALL NOT read any file outside the snapshot

#### Scenario: Request limits are enforced

- **WHEN** a call has more than 50 requests or a range longer than 400 lines
- **THEN** the tool SHALL return a validation error naming the limit exceeded

#### Scenario: Identity mismatch is rejected

- **WHEN** `expected_head_sha` or `expected_source_hash` differs from the reconstructed snapshot
- **THEN** the tool SHALL return an error naming the mismatched field and both values

### Requirement: Diagnostic fingerprint identity

A `blocker` or `important` finding with `origin: tool` or `origin: policy` in a v2 review SHALL carry a `diagnostic_fingerprint` equal to the `fingerprint` the pack records for a diagnostic with the same `tool`, `rule_id`, `path` and `line`. The reviewer SHALL copy it from the pack diagnostic instead of computing it.

#### Scenario: Fingerprint matches a pack diagnostic

- **WHEN** a v2 `blocker` or `important` finding carries a `diagnostic_fingerprint` equal to the fingerprint of a pack diagnostic with the same `tool`, `rule_id`, `path` and `line`
- **THEN** validation SHALL accept the finding as tool-backed

#### Scenario: Fingerprint from a different line does not match

- **WHEN** a v2 `blocker` or `important` finding carries a `diagnostic_fingerprint` computed for another line or rule
- **THEN** validation SHALL reject the finding naming the fingerprint
