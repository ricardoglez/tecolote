## ADDED Requirements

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
