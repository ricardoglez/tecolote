## ADDED Requirements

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
