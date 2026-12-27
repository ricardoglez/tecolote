## ADDED Requirements

### Requirement: Shared review context per head

The remote review path SHALL acquire its worktree through a shared `ReviewContext` keyed by
`(owner, repo, head_sha)`: concurrent calls for the same key SHALL share one clone, and pack plus
`validate_review` in one run SHALL clone once. Callers SHALL hold a lease with an idempotent
`dispose()`; the worktree SHALL be removed when the last lease is disposed (in `finally`).

#### Scenario: Concurrent calls for the same head clone once

- **WHEN** two review operations acquire `(owner, repo, head_sha)` simultaneously
- **THEN** the git runner SHALL perform exactly one `git clone`
- **AND** both callers SHALL receive the same worktree

#### Scenario: Pack plus validate in one run clones once

- **WHEN** the pipeline builds the pack and then validates a Review for the same head
- **THEN** the repository SHALL be cloned once for the whole run

#### Scenario: Cleanup runs on failure and dispose is idempotent

- **WHEN** the last lease for a context is released after a failure (or `dispose()` is called twice)
- **THEN** the worktree SHALL be removed before the call ends
- **AND** a second `dispose()` SHALL be a no-op
- **AND** a lease released while another caller still holds one SHALL NOT remove the shared worktree

#### Scenario: Different heads do not share a worktree

- **WHEN** two operations target different `head_sha` values of the same pull request
- **THEN** each SHALL get its own worktree and none SHALL observe the other's checkout
