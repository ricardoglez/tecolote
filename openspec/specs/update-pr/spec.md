# update-pr Specification

## Purpose
Permitir que el agente corrija la metadata de un PR ya abierto —título, descripción y estado— sin cerrarlo y abrir uno nuevo, preservando reviews, comentarios y el historial de la rama.

## Requirements

### Requirement: PrState enum
The system SHALL define a TypeScript enum `PrState` in `src/types/pr.types.ts` with values `Open = "open"` and `Closed = "closed"`. The `update_pr` tool SHALL accept `state` as this enum type.

#### Scenario: Enum values
- **WHEN** the consumer inspects the `PrState` enum
- **THEN** it SHALL contain exactly `Open` and `Closed`
- **AND** each SHALL map to its lowercase string value

#### Scenario: Filter-only state is not writable
- **WHEN** the user calls `update_pr` with `state: "all"`
- **THEN** the input schema SHALL reject the value as invalid before any HTTP request

### Requirement: Update a pull request
The system SHALL provide a tool `update_pr` that edits the mutable fields of an existing pull request by sending `PATCH /repos/{owner}/{repo}/pulls/{number}` to Gitea. The tool SHALL accept `owner`, `repo`, `number`, and at least one of `title`, `body`, `state`.

#### Scenario: Update the description only
- **WHEN** the user calls `update_pr({owner, repo, number: 42, body: "Nueva descripción"})`
- **THEN** the system SHALL send `PATCH /repos/{owner}/{repo}/pulls/42` with body `{"body": "Nueva descripción"}`
- **AND** the request payload SHALL NOT contain `title` nor `state`
- **AND** return `{ number: 42, title, state, url }` from the updated PR

#### Scenario: Update title and description together
- **WHEN** the user calls `update_pr` with both `title` and `body`
- **THEN** both keys SHALL be present in the PATCH payload

#### Scenario: Close a pull request
- **WHEN** the user calls `update_pr` with `state: "closed"`
- **THEN** the PATCH payload SHALL be `{"state": "closed"}`
- **AND** the returned `state` SHALL be `"closed"`

#### Scenario: Reopen a pull request
- **WHEN** the user calls `update_pr` with `state: "open"` on a closed PR
- **THEN** the PATCH payload SHALL be `{"state": "open"}`
- **AND** the returned `state` SHALL be `"open"`

#### Scenario: Omitted fields are not sent
- **WHEN** the user calls `update_pr` with only `title`
- **THEN** the payload SHALL contain only `title`
- **AND** the existing `body` and `state` of the PR SHALL remain unchanged

### Requirement: Empty body clears the description
The system SHALL distinguish "omit the key" from "clear the field": an omitted `body` SHALL leave the description untouched, while `body: ""` SHALL send an empty string and clear the description.

#### Scenario: Clear the description
- **WHEN** the user calls `update_pr` with `body: ""`
- **THEN** the payload SHALL be `{"body": ""}`
- **AND** the request SHALL be sent (not skipped as falsy)

#### Scenario: Omitted body is untouched
- **WHEN** the user calls `update_pr` with only `state: "closed"`
- **THEN** the payload SHALL NOT contain a `body` key

### Requirement: Validation requires at least one field
The system SHALL throw a `ValidationError` when `update_pr` is called without any of `title`, `body`, `state`, and SHALL NOT perform any HTTP request in that case. An empty `title` SHALL also be rejected.

#### Scenario: No editable field provided
- **WHEN** the user calls `update_pr` with only `owner`, `repo` and `number`
- **THEN** the system SHALL throw a `ValidationError` mentioning that at least one field is required
- **AND** `client.updatePR` SHALL NOT be called

#### Scenario: Empty title rejected
- **WHEN** the user calls `update_pr` with `title: ""`
- **THEN** the input validation SHALL fail and no HTTP request SHALL be made

### Requirement: Patch verb in the client
The system SHALL implement a `patch(path, body)` verb on `Client` using the same pipeline as `get`/`post` (auth headers, JSON content type, timeout, retry on 429/5xx, typed errors) and SHALL expose `updatePR(owner, repo, number, fields)` on top of it.

#### Scenario: PATCH uses the shared request pipeline
- **WHEN** `client.updatePR` is called
- **THEN** `fetch` SHALL be called with method `PATCH`
- **AND** with the URL `<baseUrl>/repos/{owner}/{repo}/pulls/{number}`
- **AND** with `Authorization` and `Content-Type: application/json` headers

#### Scenario: 404 translates to a tool error
- **WHEN** the PR does not exist
- **THEN** the tool SHALL return `isError: true` with a message containing `#<number>` and "not found"

#### Scenario: 401 translates to a tool error
- **WHEN** the token is invalid or expired
- **THEN** the tool SHALL return `isError: true` with the auth error message, without leaking the token

### Requirement: Tool registration
The system SHALL register `update_pr` in the MCP server's tool list with a JSON input schema derived from its Zod schema, and SHALL route `tools/call` for that name to the tool handler.

#### Scenario: Tool appears in tools/list
- **WHEN** a client calls `tools/list`
- **THEN** the response SHALL include a tool named `update_pr`
- **AND** its `inputSchema.required` SHALL contain `owner`, `repo` and `number`
