## MODIFIED Requirements

### Requirement: Required renderer sections

The rendered body SHALL include the sections Resumen, Verificación, Hallazgos, Arquitectura / system design and No revisado. Sections SHALL appear in that fixed order and SHALL NOT depend on the LLM's prose. The renderer SHALL NOT render an OpenSpec requirements matrix; pack requirements remain reviewer evidence only.

#### Scenario: Requirements section is omitted when there are no specs
- **WHEN** the validated review has no OpenSpec requirements in its pack
- **THEN** the rendered body SHALL omit any requirements section
- **AND** it SHALL include the other required sections

#### Scenario: Requirements are not rendered in the body
- **WHEN** the validated review has a pack with OpenSpec requirements
- **THEN** the rendered body SHALL NOT include a Matriz de requisitos section
- **AND** it SHALL include the other required sections in the fixed order
