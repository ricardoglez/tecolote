## MODIFIED Requirements

### Requirement: Analyzer adapter coverage

Coverage SHALL record each configured analyzer as `ran`, `skipped`, `unavailable`, `timed_out` or `parse_failed`, with a reason. Malformed or truncated output (JSON or JSON-lines) SHALL be `parse_failed`, never `ran` with zero diagnostics; text adapters like `tsc` are out of scope. A degraded adapter SHALL leave the pack valid and visible.

#### Scenario: Analyzer runs and reports normalized diagnostics
- **WHEN** a configured analyzer exits successfully with diagnostics on changed lines
- **THEN** `coverage` SHALL mark that analyzer as `ran` with its tool id and version
- **AND** each diagnostic SHALL contain the normalized fields including `path`, `line`, `severity`, `fingerprint` and `exit_code`

#### Scenario: Diagnostics outside changed lines are excluded
- **WHEN** an analyzer reports a diagnostic on a line that is not in the diff's changed line ranges
- **THEN** the pack SHALL NOT include that diagnostic in `diagnostics`
- **AND** it SHALL record the analyzer as `ran` with its filter limit

#### Scenario: Analyzer is unavailable
- **WHEN** a configured analyzer binary cannot be executed
- **THEN** `coverage` SHALL mark it `unavailable` with the reason
- **AND** the pack SHALL remain valid and SHALL include the other analyzers

#### Scenario: Analyzer times out
- **WHEN** a configured analyzer exceeds its timeout
- **THEN** the pack SHALL mark it `timed_out` with the timeout value
- **AND** the pack SHALL continue with the remaining sections

#### Scenario: Malformed analyzer output is parse_failed, never clean

- **WHEN** an analyzer exits with truncated or malformed JSON or JSON-lines output
- **THEN** `coverage` SHALL record `parse_failed` with the reason
- **AND** the analyzer SHALL NOT be recorded as `ran` with zero diagnostics

## ADDED Requirements

### Requirement: Diagnostics limited to kept files

Diagnostics SHALL normalize to `{tool, rule_id, path, line, end_line, severity, message, fingerprint, exit_code}` and carry only findings in changed files or changed line ranges among the files kept after truncation. After a diff truncates `changed_files`, `changed_files.length + limits.omitted.length` SHALL equal the untruncated changed-file count and analyzer `coverage` SHALL stay unchanged.

#### Scenario: Diagnostics outside kept files are dropped after truncation

- **WHEN** the diff truncates `changed_files` and an analyzer reports a diagnostic for a file left out of the kept files
- **THEN** the pack SHALL discard that diagnostic
- **AND** `changed_files.length + limits.omitted.length` SHALL equal the untruncated changed-file count, with analyzer `coverage` entries unchanged
