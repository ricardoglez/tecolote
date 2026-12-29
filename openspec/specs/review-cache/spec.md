# review-cache Specification

## Purpose
Consulta read-only de la caché en proceso de reviews validadas: permite saber si una review
validada existe para una identidad de fuente y recuperarla (con su render y evidencia) sin
construir de nuevo el pack de validación ni publicar nada.

## Requirements

### Requirement: Cached review query tool

The system SHALL provide a read-only `get_cached_review` tool that answers whether the process validated-review cache holds an entry for the PR head. It SHALL accept `owner`, `repo`, `number`, optional `schema_version` (`"1"` or `"2"`), optional `prompt_hash`, optional `model_id` and optional `force`. The lookup SHALL index the cache by `(owner, repo, head_sha)` and SHALL NOT rebuild the validation pack, publish, comment or call an LLM. A miss SHALL be a normal result, never a tool error.

#### Scenario: Hit payload

- **WHEN** the lookup is a hit
- **THEN** the result SHALL carry `status: "hit"`, `schema_version`, the validated `review`, its `rendered` Markdown, `evidence`, `downgrades` and (v2) `evidence_hash`

#### Scenario: Hit returns the validated review

- **WHEN** the pipeline validated a review for the PR head in this process and the tool is called for that PR
- **THEN** the tool SHALL return `status: "hit"` with the validated `review`, `rendered` and `schema_version`
- **AND** no pack build, publication, comment or LLM call SHALL happen

#### Scenario: Miss is a normal result

- **WHEN** the cache holds no entry for the requested head
- **THEN** the tool SHALL return `status: "miss"` with `reason: "miss"`
- **AND** the result SHALL NOT be a tool error

#### Scenario: Force misses without reading the cache

- **WHEN** the caller passes `force: true`
- **THEN** the tool SHALL return `status: "miss"` with `reason: "force"` without reading Gitea or the cache

#### Scenario: Schema version mismatch misses

- **WHEN** every candidate entry has another `schema_version`
- **THEN** the tool SHALL return `status: "miss"` with `reason: "schema_version_mismatch"`

#### Scenario: Partial identity is filtered, never ignored

- **WHEN** the caller passes only `prompt_hash` or only `model_id`
- **THEN** only cached keys matching the provided field(s) SHALL be considered
- **AND** if none matches the tool SHALL return `status: "miss"` with `reason: "miss"`

#### Scenario: PR read failure is reported, not disguised as a miss

- **WHEN** the current PR head cannot be read from Gitea
- **THEN** the tool SHALL return the typed tool error for that failure
- **AND** it SHALL NOT return `status: "miss"`

#### Scenario: Tool inventory

- **WHEN** the MCP tool registry is built
- **THEN** it SHALL expose 21 tools including `get_cached_review`
- **AND** the READMEs SHALL document the new tool
