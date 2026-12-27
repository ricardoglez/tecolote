## ADDED Requirements

### Requirement: Pack version selection

The pack SHALL declare `pack_version` as `v1` or `v2`. `v1` SHALL remain the default and its `pack_hash` SHALL stay frozen. When `v2` is requested, the pack SHALL carry `source_hash` and `evidence_hash` instead of `pack_hash` and SHALL NOT alter the `v1` payload.

#### Scenario: Default pack is v1

- **WHEN** a pack is built without requesting a version
- **THEN** `pack_version` SHALL be `v1`
- **AND** the pack SHALL carry the unchanged `pack_hash`

#### Scenario: v2 pack carries both hashes

- **WHEN** a pack is built with `pack_version: "v2"`
- **THEN** the pack SHALL carry `source_hash` and `evidence_hash`
- **AND** SHALL NOT carry `pack_hash`

### Requirement: Explicit source and evidence hashes

`source_hash` SHALL be the SHA-256 of: `version` (2), `repo`, `pr_number`, `base_sha`, `head_sha`, `merge_base`, `changed_files`, `specs` (`has_openspec`, `requirements`), `policy` (with `source_sha256`), `limits` (`max_files`, `max_diff_lines`). `evidence_hash` SHALL be the SHA-256 of: `source_hash`, `ci`, `specs` (`status`, `validation`, `list`), `coverage` (with `analyzers`), `diagnostics`, `limits` (`truncated`, `omitted`). `symbols` SHALL be excluded from both.

#### Scenario: CI transition moves only the evidence hash

- **WHEN** two v2 packs differ only in `ci.state` (`pending` then `success`)
- **THEN** both `source_hash` values SHALL be identical
- **AND** their `evidence_hash` values SHALL differ

#### Scenario: Observed specs evidence moves only the evidence hash

- **WHEN** two v2 packs differ only in `specs.status`, `specs.validation` or `specs.list`
- **THEN** `evidence_hash` SHALL change
- **AND** their `source_hash` values SHALL be identical

#### Scenario: Distinct invalid policies produce distinct source hashes

- **WHEN** two v2 packs differ only in the content of an invalid `.tecolote.yaml`
- **THEN** their `source_hash` values SHALL differ

#### Scenario: Symbols never enter either hash

- **WHEN** two v2 packs differ only in `symbols.status`
- **THEN** both `source_hash` and `evidence_hash` SHALL be identical

#### Scenario: Coverage or truncation moves the evidence hash

- **WHEN** a v2 pack changes analyzer coverage, diagnostics or truncation while the source stays equal
- **THEN** `evidence_hash` SHALL change
- **AND** `source_hash` SHALL stay identical

### Requirement: Per-file content hashes in v2

Each v2 `ChangedFile` SHALL carry `head_content_sha256` and `merge_base_content_sha256`, the SHA-256 of the file blob at the head and at the merge-base. A side with no file blob (deleted or absent file, gitlink or tree) SHALL have its hash `null`.

#### Scenario: Modified file has both content hashes

- **WHEN** a v2 pack includes a modified file
- **THEN** its entry SHALL carry the SHA-256 of its head blob and of its merge-base blob

#### Scenario: Deleted file has no head hash

- **WHEN** a v2 pack includes a file deleted at the head
- **THEN** its `head_content_sha256` SHALL be `null`
- **AND** its `merge_base_content_sha256` SHALL be the SHA-256 of the blob at the merge-base

#### Scenario: Non-blob entry has null hash

- **WHEN** a v2 pack includes a changed path that is a gitlink or a tree at the head
- **THEN** its `head_content_sha256` SHALL be `null`
- **AND** pack generation SHALL NOT fail

## MODIFIED Requirements

### Requirement: Stable pack hash

A `pack_version: v1` pack SHALL carry `pack_hash`, the SHA-256 hex digest of its canonical payload. Two builds of the same `head_sha`, `pack_version` and policy content SHALL produce byte-identical canonical JSON and the same `pack_hash`, even when the temporary worktree lives at different paths. The heuristic `symbols` section SHALL be excluded from the hashed canonical payload. A `pack_version: v2` pack SHALL instead carry `source_hash` and `evidence_hash`.

#### Scenario: Same head produces the same hash
- **WHEN** two v1 packs are built for the same pull request head in two different temporary directories
- **THEN** their canonical JSON SHALL be byte-identical
- **AND** both `pack_hash` values SHALL be the same 64-character SHA-256 hex string

#### Scenario: Heuristic symbols do not change the hash
- **WHEN** two v1 packs share `head_sha`, `pack_version` and policy but one has `symbols.status: ok` and the other `unavailable`
- **THEN** both `pack_hash` values SHALL be identical
- **AND** each pack SHALL still include its own `symbols` section

#### Scenario: Changed head or policy produces a different hash
- **WHEN** the `head_sha` or policy content changes while `pack_version` stays `v1`
- **THEN** the resulting `pack_hash` SHALL differ from the original

### Requirement: Deterministic review pack tool

The system SHALL provide a read-only `get_review_pack` tool and a CLI command that accept `owner`, `repo`, `number`, optional `head_sha` and optional `pack_version` (`v1` default, or `v2`) and return a canonical ReviewPack JSON. It SHALL inspect an isolated temporary worktree and SHALL NOT modify the reviewed repository, the caller checkout, or Gitea state. A missing PR SHALL return a not-found error; a `head_sha` mismatch SHALL return a validation error naming both shas.

#### Scenario: Build a pack for an open pull request
- **WHEN** the user calls `get_review_pack({owner: "octo", repo: "tecolote-sandbox", number: 31})`
- **THEN** the tool SHALL resolve the pull request head sha and return a ReviewPack JSON for that head
- **AND** the response SHALL include `schema_version`, `head_sha`, `base_sha`, `merge_base`, `changed_files`, `pack_hash`, `limits` and `coverage`

#### Scenario: v2 pack response carries the two hashes
- **WHEN** the user calls `get_review_pack` with `pack_version: "v2"`
- **THEN** the response SHALL include `source_hash` and `evidence_hash`
- **AND** SHALL NOT include `pack_hash`

#### Scenario: Pull request not found
- **WHEN** the user calls `get_review_pack` with a pull request number that does not exist
- **THEN** the tool SHALL return a not-found tool error containing the repository and the PR number

#### Scenario: Head sha mismatch
- **WHEN** the user passes `head_sha: "deadbeef"` and the pull request head is a different sha
- **THEN** the tool SHALL return a validation error that names the requested sha and the actual head sha
- **AND** it SHALL NOT return a pack for a different commit

#### Scenario: Read-only side effects
- **WHEN** a pack is built successfully
- **THEN** no files in the reviewed repository or caller working tree SHALL be modified
- **AND** no write request SHALL be sent to the Gitea API
- **AND** the temporary worktree SHALL be removed before the call returns, including on failure

### Requirement: Diff facts and changed line ranges

The pack SHALL record every changed file with `status`, `additions`, `deletions`, detected language when known, and hunks containing `old_start`, `old_lines`, `new_start`, `new_lines` and `changed_line_ranges` for added or modified new-side lines and deleted old-side lines. Binary files SHALL be marked `binary: true` with no hunks. When the diff exceeds configured limits, the pack SHALL truncate deterministically by path order, set `limits.truncated: true`, and list the omitted paths. A v2 pack SHALL additionally record `head_content_sha256` and `merge_base_content_sha256` per file.

#### Scenario: Added and modified lines become new-side ranges
- **WHEN** a TypeScript file has three added lines and one modified line in a hunk
- **THEN** its `changed_line_ranges` SHALL include those new-side line numbers
- **AND** the file entry SHALL record its `additions`, `deletions` and detected language

#### Scenario: Deleted lines keep their old-side numbers
- **WHEN** a hunk deletes two lines without adding new-side lines
- **THEN** the entry SHALL record the deleted old-side line numbers separately from new-side ranges
- **AND** no invented new-side line number SHALL be added

#### Scenario: Binary file is declared without hunks
- **WHEN** the diff contains a binary asset
- **THEN** the file entry SHALL have `binary: true`
- **AND** it SHALL NOT contain a `hunks` array with fabricated text

#### Scenario: Truncation is deterministic and declared
- **WHEN** the number of changed files or diff lines exceeds `limits.max_files` or `limits.max_diff_lines`
- **THEN** the pack SHALL keep files in ascending path order up to the limit
- **AND** set `limits.truncated: true`
- **AND** list the omitted paths in `limits.omitted`

### Requirement: Repository policy configuration

The pack SHALL load `.tecolote.yaml` when present, supporting `version: 1`, `symbols`, `checks`, `rules` and `limits`. A missing file SHALL produce `policy.status: missing` with safe defaults (`symbols: none`, no checks, default limits). Invalid YAML, an unsupported version, or an unknown field SHALL produce `policy.status: invalid` with the parser error, and SHALL NOT fail pack generation or silently discard the file. A v2 policy section SHALL record `source_sha256`, the SHA-256 of the raw `.tecolote.yaml` bytes, or `null` when the file is absent; a v1 policy section SHALL NOT carry `source_sha256`.

#### Scenario: Valid policy is loaded
- **WHEN** the head contains a valid `.tecolote.yaml` with `version: 1`, limits and rules
- **THEN** the pack SHALL set `policy.status: valid`
- **AND** include the effective limits, checks and rules in the policy section

#### Scenario: Policy file absent
- **WHEN** the head has no `.tecolote.yaml`
- **THEN** the pack SHALL set `policy.status: missing`
- **AND** apply safe defaults with `symbols: none` and no configured checks

#### Scenario: Invalid policy is reported, not hidden
- **WHEN** `.tecolote.yaml` contains malformed YAML or `version: 99`
- **THEN** the pack SHALL set `policy.status: invalid` and include the parser/version error
- **AND** pack generation SHALL continue with safe defaults

#### Scenario: Raw policy content is hashed

- **WHEN** a v2 pack is built and the head contains a `.tecolote.yaml`
- **THEN** `policy.source_sha256` SHALL equal the SHA-256 of the raw file bytes (the blob at the head)
- **AND** it SHALL be `null` when the file is absent
- **AND** a v1 pack's policy section SHALL NOT include `source_sha256`
