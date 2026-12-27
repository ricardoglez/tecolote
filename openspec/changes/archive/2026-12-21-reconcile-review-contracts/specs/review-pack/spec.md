## MODIFIED Requirements

### Requirement: Canonical pack serialization

The pack SHALL serialize as canonical JSON with sorted keys and SHALL exclude timestamps, absolute filesystem paths and other volatile metadata from its canonical payload, and SHALL NOT carry `generated_at` or `worktree_path` keys at all. A pack missing a required section SHALL fail validation instead of being emitted silently.

#### Scenario: Volatile metadata is not hashed

- **WHEN** a pack is built for a pull request
- **THEN** the serialized pack SHALL NOT contain `generated_at` or `worktree_path` keys
- **AND** two builds of the same head whose only difference is when they ran SHALL produce the same canonical payload

#### Scenario: Missing required section fails validation

- **WHEN** a serialized pack lacks the `changed_files` or `specs` section
- **THEN** pack validation SHALL fail with an error naming the missing section
