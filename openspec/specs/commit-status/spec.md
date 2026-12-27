# commit-status Specification

## Purpose
Que un agente pueda leer el estado combinado de CI del commit de un PR (o de cualquier ref) desde
el contrato de tecolote, sin consultar la API de Gitea por fuera: qué checks corrieron, cómo les
fue y el veredicto combinado del servidor.

## Requirements

### Requirement: Get combined commit status
The system SHALL provide a tool `get_commit_status` that requests `GET /repos/{owner}/{repo}/commits/{ref}/status` and returns the ref as given, the resolved `sha`, the combined `state`, `total_count`, and one entry per status with its `context`, `status`, `description` and `target_url`.

#### Scenario: Combined status of a branch
- **WHEN** the user calls `get_commit_status({owner: "octo", repo: "app", ref: "main"})`
- **THEN** the system SHALL `GET /repos/octo/app/commits/main/status`
- **AND** return `{ref: "main", sha, state, total_count, statuses}` where `statuses` has one entry per status with `context`, `status`, `description` and `target_url`

#### Scenario: Short SHA is passed through
- **WHEN** the user calls `get_commit_status` with `ref: "cb02a7c"`
- **THEN** the system SHALL send that ref as-is in the path (no client-side length check)
- **AND** the returned `sha` SHALL be the full SHA resolved by Gitea

#### Scenario: Status entries carry no Gitea noise
- **WHEN** Gitea's `CombinedStatus` includes `repository`, `commit_url`, `url`, or per-status `id`, `creator`, `created_at` and `updated_at`
- **THEN** the tool's result SHALL NOT include those fields

#### Scenario: Commit without any status
- **WHEN** the commit has no statuses (`total_count: 0`, and Gitea answers `statuses: null`)
- **THEN** the tool SHALL return a successful result with `state` as Gitea reports it (`pending`), `total_count: 0` and `statuses: []` (an empty list, never `null`)
- **AND** SHALL NOT treat it as an error

### Requirement: Commit status errors and input validation
The tool SHALL reject a missing or empty `ref` before making any HTTP request, and SHALL translate Gitea's 404 into a clear not-found error naming the ref and the repository.

#### Scenario: Empty ref rejected before the request
- **WHEN** the user calls `get_commit_status` with `ref: ""`
- **THEN** the input validation SHALL fail
- **AND** no HTTP request SHALL be made

#### Scenario: Missing ref
- **WHEN** the user calls `get_commit_status` without `ref`
- **THEN** the input validation SHALL fail

#### Scenario: Ref does not exist
- **WHEN** Gitea answers 404 for the ref
- **THEN** the tool SHALL return `isError: true` with a message containing the ref and "not found"
- **AND** SHALL NOT retry

#### Scenario: Token without access to the repository
- **WHEN** Gitea answers 403
- **THEN** the tool SHALL return `isError: true` surfacing the permission error message
