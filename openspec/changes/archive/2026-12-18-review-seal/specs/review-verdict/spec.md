## ADDED Requirements

### Requirement: Review status seal

The rendered body SHALL end with a status seal (a Markdown image after `---`, after the last required section) derived from the validated `verdict.value`: `looks_good` → green `seal-looks-good.svg`; `looks_good_with_notes` → blue `seal-looks-good-with-notes.svg`; `changes_required` → red `seal-changes-required.svg`. Its `alt` SHALL carry the verdict, its meaning and the reviewed `head_sha`. The seal SHALL be deterministic and SHALL NOT change sections, order, inline comments, gate or validation.

#### Scenario: Clean review ends with the green seal
- **WHEN** a validated review has `verdict.value: "looks_good"`
- **THEN** the rendered body SHALL end with a Markdown image of `seal-looks-good.svg` after a `---` separator
- **AND** its alt text SHALL identify `looks_good` as having no findings

#### Scenario: Notes review ends with the blue seal
- **WHEN** a validated review has `verdict.value: "looks_good_with_notes"`
- **THEN** the rendered body SHALL end with a Markdown image of `seal-looks-good-with-notes.svg`
- **AND** its alt text SHALL identify `looks_good_with_notes` as having notes

#### Scenario: Changes-required review ends with the red seal
- **WHEN** a validated review has `verdict.value: "changes_required"`
- **THEN** the rendered body SHALL end with a Markdown image of `seal-changes-required.svg`
- **AND** its alt text SHALL identify `changes_required` as requiring changes

#### Scenario: Seal alt includes the reviewed commit
- **WHEN** a validated review has `head_sha: "<sha>"`
- **THEN** the seal image alt text SHALL contain that `<sha>`
- **AND** the alt text SHALL include the verdict and its meaning

#### Scenario: Seal does not alter the rest of the rendered review
- **WHEN** the same validated review is rendered twice
- **THEN** both bodies, including the seal, SHALL be byte-identical
- **AND** the fixed sections SHALL remain in their required order before the seal and inline comments SHALL be unchanged

### Requirement: Review status seal assets

Each referenced seal file (`seal-looks-good.svg`, `seal-looks-good-with-notes.svg`, `seal-changes-required.svg`) SHALL exist under `assets/` as an SVG containing the tecolote owl logo and the green, blue or red tone of its verdict.

#### Scenario: Seal assets exist with the tecolote logo and their own tone
- **WHEN** the renderer references `seal-looks-good.svg`, `seal-looks-good-with-notes.svg` and `seal-changes-required.svg`
- **THEN** each file SHALL exist under `assets/`, include an SVG `<path>` of the tecolote owl and use its green, blue or red background respectively

### Requirement: Review status seal base URL

The default seal base URL SHALL point to the canonical repository's assets at the release tag matching the package version (`v<version>`). A `sealBaseUrl` render option SHALL override that base URL (trailing slashes normalized), and `publishReview` SHALL resolve it from `TECOLOTE_SEAL_BASE_URL` when the option is absent. The renderer SHALL stay a pure function of the validated review plus that explicit option.

#### Scenario: Default seal URL uses the package version tag
- **WHEN** no `sealBaseUrl` option is provided and a review is rendered
- **THEN** the seal image URL SHALL use `https://raw.githubusercontent.com/ricardoglez/tecolote/v<version>/assets/<seal>.svg` where `<version>` is the package version

#### Scenario: Option override serves seals from a self-hosted copy
- **WHEN** `sealBaseUrl` points to another base URL
- **THEN** the rendered seal image URL SHALL use that base URL with trailing slashes removed
- **AND** the rendered body SHALL remain byte-identical for repeated renders with the same option

#### Scenario: Renderer purity is not affected by the environment
- **WHEN** `TECOLOTE_SEAL_BASE_URL` is set but `renderReview` is called without `sealBaseUrl`
- **THEN** the rendered body SHALL use the default versioned seal URL
