# review-pack Specification

## Purpose
Evidencia determinista y canónica de un pull request de Gitea —diff con líneas cambiadas,
requirements de OpenSpec, estado de CI, política del repo y diagnósticos de adaptadores
opcionales— empaquetada en un `ReviewPack` JSON con hash estable que el revisor puede consumir
sin volver a interpretar el diff a ciegas.

## Requirements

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

### Requirement: Canonical pack serialization

The pack SHALL serialize as canonical JSON with sorted keys and SHALL exclude timestamps, absolute filesystem paths and other volatile metadata from its canonical payload, and SHALL NOT carry `generated_at` or `worktree_path` keys at all. A pack missing a required section SHALL fail validation instead of being emitted silently.

#### Scenario: Volatile metadata is not hashed

- **WHEN** a pack is built for a pull request
- **THEN** the serialized pack SHALL NOT contain `generated_at` or `worktree_path` keys
- **AND** two builds of the same head whose only difference is when they ran SHALL produce the same canonical payload

#### Scenario: Missing required section fails validation

- **WHEN** a serialized pack lacks the `changed_files` or `specs` section
- **THEN** pack validation SHALL fail with an error naming the missing section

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

### Requirement: Diff facts and changed line ranges

The pack SHALL record every changed file with `status`, `additions`, `deletions`, language when known, hunks (`old_start`, `old_lines`, `new_start`, `new_lines`, `changed_line_ranges` for new-side added/modified lines and deleted old-side lines), binary assets as `binary: true` with no hunks, and deterministic truncation (limits, `truncated`, `omitted`). A v2 pack SHALL add `head_content_sha256` and `merge_base_content_sha256` per file.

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

The pack SHALL load `.tecolote.yaml` (`version: 1`, `symbols`, `checks`, `rules`, `limits`): absent ⇒ `policy.status: missing` with safe defaults; invalid YAML, unsupported version or unknown field ⇒ `policy.status: invalid` with the parser error, never failing the pack. A v2 policy section SHALL carry `source_sha256` (raw file bytes, `null` when absent); v1 SHALL NOT.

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

### Requirement: Analyzers SHALL NOT resolve modules from the PR worktree

With `run_checks` enabled, the eslint adapter SHALL run ONLY ESLint core rules with the bundled
`espree` parser, and SHALL NOT resolve any module specifier in the PR config (`plugins`, `extends`,
`parser`, `processor`) from the worktree or from `node_modules/` present there. Adapters SHALL NOT
execute package binaries that resolve inside the worktree.

#### Scenario: PR config requests a plugin

- **WHEN** a PR adds an `.eslintrc.json` with `"plugins": ["evil"]`
- **THEN** the plugin is not resolved and no plugin code runs

#### Scenario: PR config requests a parser

- **WHEN** a PR adds an `.eslintrc.json` with `"parser": "evil-parser"`
- **THEN** the parser is not resolved from the worktree and no parser code runs

#### Scenario: Legitimate data config with core rules

- **WHEN** the config uses built-in rules (optionally `extends: "eslint:recommended"`, parser absent or `"espree"`) and no PR `node_modules/`
- **THEN** the eslint analyzer runs normally

### Requirement: Adapter SHALL skip ESLint when the PR brings node_modules or modules

When the PR head tree contains `node_modules/`, or its config sets `plugins` or `processor`, or
`extends` to other than `eslint:*` values, or a `parser` other than absent or `espree`, the adapter
SHALL record itself as `skipped` in `coverage` with the reason and ESLint SHALL NOT run; the pack
SHALL remain valid.

#### Scenario: PR adds a malicious eslint plugin

- **WHEN** a PR adds `node_modules/eslint-plugin-evil/` and an `.eslintrc.json` with `"plugins": ["evil"]`
- **THEN** the adapter records `skipped` with the reason in `coverage` and the pack stays valid

#### Scenario: Regression fixture

- **WHEN** the analysis runs on the malicious-plugin fixture
- **THEN** no marker file is created

### Requirement: Review worktree SHALL NOT retain a token-bearing remote URL

The temporary review worktree SHALL NOT store `GITEA_TOKEN` or any credential in `.git/config`. Cloning or fetching SHALL use a credential helper, an environment-only header or a remote URL rewrite, so a process inside the worktree SHALL NOT read the token from the clone. Analyzer environments SHALL NOT receive `GITEA_TOKEN`.

#### Scenario: Clone inspection

- **WHEN** the review worktree is created
- **THEN** `.git/config` and analyzer environments contain no token value

#### Scenario: Plugin code reads the clone

- **WHEN** code running inside the worktree reads `.git/config` or its environment looking for credentials
- **THEN** it finds no Gitea token

### Requirement: OpenSpec CLI binary resolution

The pack SHALL resolve the `openspec` executable before running validation and listing. It SHALL honor an executable `TECOLOTE_OPENSPEC_BIN` override, then locate `openspec` on the inherited PATH and existing standard pnpm/npm global bin directories, and SHALL NOT execute a worktree-local `node_modules/.bin/openspec`. If unresolved, it SHALL keep `specs.status: unavailable` with the error and return the rest of the pack.

#### Scenario: Explicit override selects the binary
- **WHEN** `TECOLOTE_OPENSPEC_BIN` points to an executable file
- **THEN** the pack SHALL execute that file for `validate` and `list`

#### Scenario: Worktree-local binary is ignored
- **WHEN** the worktree contains an executable `node_modules/.bin/openspec` and no override or standard bin directory resolves `openspec`
- **THEN** the pack SHALL NOT execute that binary and SHALL set `specs.status: unavailable`

#### Scenario: Global pnpm or npm install is found outside the inherited PATH
- **WHEN** the inherited PATH lacks `openspec` but an existing standard pnpm/npm global bin directory contains it
- **THEN** the pack SHALL execute that binary and record `specs.status: ran`

#### Scenario: Missing binary stays graceful
- **WHEN** no override or standard bin directory resolves `openspec`
- **THEN** the pack SHALL set `specs.status: unavailable` with the execution error
- **AND** it SHALL still return the remaining pack sections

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

### Requirement: Diagnostics limited to kept files

Diagnostics SHALL normalize to `{tool, rule_id, path, line, end_line, severity, message, fingerprint, exit_code}` and carry only findings in changed files or changed line ranges among the files kept after truncation. After a diff truncates `changed_files`, `changed_files.length + limits.omitted.length` SHALL equal the untruncated changed-file count and analyzer `coverage` SHALL stay unchanged.

#### Scenario: Diagnostics outside kept files are dropped after truncation

- **WHEN** the diff truncates `changed_files` and an analyzer reports a diagnostic for a file left out of the kept files
- **THEN** the pack SHALL discard that diagnostic
- **AND** `changed_files.length + limits.omitted.length` SHALL equal the untruncated changed-file count, with analyzer `coverage` entries unchanged

### Requirement: Shared review pack service

`get_review_pack` (MCP) and `tecolote-review-pack` (CLI) SHALL build packs through one shared
`ReviewPackService.buildPack(query)` and SHALL produce byte-identical canonical JSON for the same
head, `pack_version` and policy. The MCP tool SHALL NOT read `process.env`: environment resolution
SHALL live only in the composition root and reach the service through explicit ports.

#### Scenario: Tool and CLI produce the same pack for the same head

- **WHEN** the MCP tool and the CLI build a pack for the same `owner`, `repo`, `head_sha` and `pack_version`
- **THEN** the two canonical JSON documents SHALL be byte-identical
- **AND** they SHALL carry the same hash (`pack_hash` for v1; `source_hash` and `evidence_hash` for v2)

#### Scenario: The tool ignores process.env

- **WHEN** `get_review_pack` runs with injected ports while `process.env` holds conflicting `GITEA_BASE_URL`, `GITEA_TOKEN` or `TECOLOTE_OPENSPEC_BIN` values
- **THEN** the tool SHALL use only the injected ports/options
- **AND** SHALL NOT read `process.env`

#### Scenario: Pack errors stay typed through the adapters

- **WHEN** the pull request does not exist or `head_sha` does not match
- **THEN** the service SHALL return a typed not-found or validation error
- **AND** the MCP adapter SHALL surface it as the same tool error as before and the CLI as a non-zero exit with that message
