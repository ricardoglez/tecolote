# review-pack

## Purpose

Evidencia determinista y canónica de un pull request de Gitea —diff con líneas cambiadas,
requirements de OpenSpec, estado de CI, política del repo y diagnósticos de adaptadores
opcionales— empaquetada en un `ReviewPack` JSON con hash estable que el revisor puede consumir
sin volver a interpretar el diff a ciegas.

## ADDED Requirements

### Requirement: Deterministic review pack tool

The system SHALL provide a read-only `get_review_pack` tool and a CLI command that accept `owner`, `repo`, `number` and optional `head_sha` and return a canonical ReviewPack JSON. It SHALL inspect an isolated temporary worktree and SHALL NOT modify the reviewed repository, the caller checkout, or Gitea state. A missing PR SHALL return a not-found error; a `head_sha` mismatch SHALL return a validation error naming both shas.

#### Scenario: Build a pack for an open pull request
- **WHEN** the user calls `get_review_pack({owner: "octo", repo: "tecolote-sandbox", number: 31})`
- **THEN** the tool SHALL resolve the pull request head sha and return a ReviewPack JSON for that head
- **AND** the response SHALL include `schema_version`, `head_sha`, `base_sha`, `merge_base`, `changed_files`, `pack_hash`, `limits` and `coverage`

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

### Requirement: Canonical pack serialization

The pack SHALL serialize as canonical JSON with sorted keys and SHALL exclude timestamps, absolute filesystem paths and other volatile metadata from its canonical payload. A pack missing a required section SHALL fail validation instead of being emitted silently.

#### Scenario: Volatile metadata is not hashed
- **WHEN** the builder records `generated_at` or a worktree path
- **THEN** those fields SHALL NOT appear inside the hashed canonical payload
- **AND** changing only the generation timestamp SHALL NOT change the canonical payload

#### Scenario: Missing required section fails validation
- **WHEN** a serialized pack lacks the `changed_files` or `specs` section
- **THEN** pack validation SHALL fail with an error naming the missing section

### Requirement: Stable pack hash

`pack_hash` SHALL be the SHA-256 hex digest of the canonical payload. Two builds of the same `head_sha`, `pack_version` and policy content SHALL produce byte-identical canonical JSON and the same `pack_hash`, even when the temporary worktree lives at different paths. The heuristic `symbols` section SHALL be excluded from the hashed canonical payload.

#### Scenario: Same head produces the same hash
- **WHEN** two packs are built for the same pull request head in two different temporary directories
- **THEN** their canonical JSON SHALL be byte-identical
- **AND** both `pack_hash` values SHALL be the same 64-character SHA-256 hex string

#### Scenario: Heuristic symbols do not change the hash
- **WHEN** two packs share `head_sha`, `pack_version` and policy but one has `symbols.status: ok` and the other `unavailable`
- **THEN** both `pack_hash` values SHALL be identical
- **AND** each pack SHALL still include its own `symbols` section

#### Scenario: Changed head or policy produces a different hash
- **WHEN** the `head_sha` or policy content changes while `pack_version` stays the same
- **THEN** the resulting `pack_hash` SHALL differ from the original

### Requirement: Diff facts and changed line ranges

The pack SHALL record every changed file with `status`, `additions`, `deletions`, detected language when known, and hunks containing `old_start`, `old_lines`, `new_start`, `new_lines` and `changed_line_ranges` for added or modified new-side lines and deleted old-side lines. Binary files SHALL be marked `binary: true` with no hunks. When the diff exceeds configured limits, the pack SHALL truncate deterministically by path order, set `limits.truncated: true`, and list the omitted paths.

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

### Requirement: OpenSpec requirement extraction

When the reviewed repository contains `openspec/`, the pack SHALL extract each requirement from the change deltas and master specs with its name, text, `path`, `line` and source section. Requirements SHALL be ordered deterministically by path and line. The extraction SHALL NOT invent requirements when a spec file contains no requirement headings; repositories without `openspec/` SHALL set `has_openspec: false` and omit requirement entries.

#### Scenario: Requirements include real file and line anchors
- **WHEN** the head contains `openspec/changes/<change>/specs/<capability>/spec.md` with requirement headings
- **THEN** each requirement entry SHALL carry the requirement name, text, `path`, `line` and delta section (`ADDED`, `MODIFIED` or `REMOVED`)
- **AND** the recorded `line` SHALL point to the actual `### Requirement:` heading in that head file

#### Scenario: Repository without OpenSpec
- **WHEN** the reviewed repository has no `openspec/` directory
- **THEN** the pack SHALL set `has_openspec: false`
- **AND** the requirements list SHALL be empty
- **AND** pack generation SHALL continue normally

#### Scenario: Spec file without requirement headings
- **WHEN** a markdown file under `openspec/` is not a spec or contains no `### Requirement:` headings
- **THEN** the extractor SHALL not fabricate a requirement entry
- **AND** it SHALL not fail the pack for that file

### Requirement: OpenSpec validation evidence

When the reviewed repository contains `openspec/`, the pack SHALL run `openspec validate --all --strict` and `openspec list` against the head and SHALL record the real stdout summary, exit code and command status. A non-zero exit code SHALL be recorded verbatim and SHALL NOT be swallowed. If the `openspec` CLI is unavailable, the pack SHALL record `specs.status: unavailable` with the reason and SHALL still return the rest of the pack.

#### Scenario: Validation passes at the head
- **WHEN** the head has `openspec/` and `openspec validate --all --strict` exits 0
- **THEN** the pack SHALL record `specs.validation.exit_code: 0` and the actual stdout summary
- **AND** `specs.status` SHALL indicate the command ran

#### Scenario: Validation fails at the head
- **WHEN** `openspec validate --all --strict` exits non-zero
- **THEN** the pack SHALL record the non-zero exit code and the real stdout/stderr summary
- **AND** it SHALL NOT present the validation as successful

#### Scenario: OpenSpec CLI is unavailable
- **WHEN** the repository has `openspec/` but the CLI cannot be executed
- **THEN** the pack SHALL set `specs.status: unavailable` with the execution error
- **AND** it SHALL still return the remaining pack sections

### Requirement: CI status snapshot

The pack SHALL include the combined commit status of `head_sha` with `state`, `total_count` and each status `context`, `status`, `description` and `target_url`. When the API reports `total_count: 0` or a null `statuses` field, the pack SHALL record `ci.state: no_checks` and SHALL NOT report success. When the CI API fails, the pack SHALL record `ci.state: unavailable` with the HTTP error and SHALL still return the pack.

#### Scenario: Head has completed checks
- **WHEN** the commit status endpoint returns a success state with one status entry
- **THEN** the pack SHALL include that state, `total_count` and the entry's `context`, `status`, `description` and `target_url`

#### Scenario: Head has no checks
- **WHEN** the commit status endpoint returns `pending`, `total_count: 0` and `statuses: null`
- **THEN** the pack SHALL record `ci.state: no_checks`
- **AND** `ci.statuses` SHALL be an empty array

#### Scenario: CI API failure is isolated
- **WHEN** the commit status request fails with an HTTP error
- **THEN** the pack SHALL record `ci.state: unavailable` and the HTTP status/code
- **AND** the pack SHALL still be returned with its other sections

### Requirement: Repository policy configuration

The pack SHALL load `.tecolote.yaml` when present, supporting `version: 1`, `symbols`, `checks`, `rules` and `limits`. A missing file SHALL produce `policy.status: missing` with safe defaults (`symbols: none`, no checks, default limits). Invalid YAML, an unsupported version, or an unknown field SHALL produce `policy.status: invalid` with the parser error, and SHALL NOT fail pack generation or silently discard the file.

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

### Requirement: Analyzer adapter coverage

The pack SHALL record `coverage` for each configured analyzer as `ran`, `skipped`, `unavailable` or `timed_out`, with a reason. Diagnostics SHALL normalize to `{tool, rule_id, path, line, end_line, severity, message, fingerprint, exit_code}` and include only findings in changed files or changed line ranges. An unavailable or timed-out adapter SHALL leave the pack valid and SHALL be reported in `coverage`; it SHALL NOT disappear silently.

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

### Requirement: Analyzer execution safety

The system SHALL execute configured analyzer commands only when an explicit `run_checks` option is enabled, and SHALL run them inside the isolated temporary worktree with a timeout. It SHALL NOT install packages, invoke package managers to fetch dependencies, or require network access for analyzers. With no configured checks or `run_checks` disabled, the pack SHALL run no external analyzer command beyond git, `openspec` when applicable and the configured symbol provider.

#### Scenario: Run checks disabled skips configured commands
- **WHEN** `.tecolote.yaml` defines a check but `run_checks` is false
- **THEN** the pack SHALL NOT execute that command
- **AND** `coverage` SHALL mark the check `skipped` with the reason

#### Scenario: Configured symbol provider is policy-driven, not run_checks-gated
- **WHEN** `.tecolote.yaml` sets `symbols: codegraph` and `run_checks` is false
- **THEN** the pack MAY run `codegraph` inside the isolated worktree within the symbol time budget
- **AND** SHALL NOT run any configured check command

#### Scenario: Timed out command is terminated
- **WHEN** a configured check exceeds its timeout
- **THEN** the system SHALL terminate the process
- **AND** record `timed_out` in `coverage`
- **AND** still return the pack

#### Scenario: No package installation from analyzer execution
- **WHEN** an analyzer adapter runs a configured check
- **THEN** the adapter SHALL NOT invoke a package manager install or fetch dependencies
- **AND** it SHALL NOT write inside the caller's checkout

### Requirement: Optional symbol provider selection

The system SHALL support `symbols`: `none` (default), `codegraph` or a later adapter. With `none`, the pack SHALL set `symbols.status: skipped` and SHALL NOT invoke symbol tooling. With `codegraph`, the pack SHALL ensure `.codegraph` exists in the isolated worktree within a total time budget and MAY add labeled heuristic symbol impact; a missing CLI, failed init, missing index or exhausted budget SHALL set `symbols.status: unavailable` with the reason and keep the pack valid.

#### Scenario: Symbols disabled by default
- **WHEN** `.tecolote.yaml` omits `symbols` or sets `symbols: none`
- **THEN** the pack SHALL set `symbols.status: skipped`
- **AND** it SHALL NOT invoke `codegraph` or any other symbol tool

#### Scenario: CodeGraph index built inside the isolated worktree
- **WHEN** `symbols: codegraph` is configured and `.codegraph` is absent in the isolated worktree
- **THEN** the pack SHALL build the index with `codegraph init` inside that worktree
- **AND** SHALL NOT write `.codegraph` inside the caller's checkout

#### Scenario: CodeGraph provider unavailable
- **WHEN** `symbols: codegraph` is configured but the CLI is missing, `codegraph init` fails, or `.codegraph` is still missing after init
- **THEN** the pack SHALL set `symbols.status: unavailable` with the reason
- **AND** the pack SHALL remain valid and usable for review

#### Scenario: Symbol section respects its total time budget
- **WHEN** `symbols: codegraph` is configured and the provider (init, queries or relations) exceeds the symbol time budget
- **THEN** the pack SHALL set `symbols.status: unavailable` with the reason
- **AND** the pack SHALL remain valid and usable for review

#### Scenario: Symbol output is labeled heuristic
- **WHEN** the CodeGraph provider runs successfully
- **THEN** the `symbols` section SHALL include `provider: "codegraph"` and `confidence`
- **AND** symbol impact SHALL NOT be treated as a deterministic gate check
