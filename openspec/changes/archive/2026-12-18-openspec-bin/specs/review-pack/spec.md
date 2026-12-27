## ADDED Requirements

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
