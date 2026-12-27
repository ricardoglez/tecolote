## MODIFIED Requirements

### Requirement: List review comments

The system SHALL provide a tool `list_review_comments` that returns the review comments of a pull request, each with its `id`, `review_id`, `path`, `line`, `author`, `resolved` flag, `created_at`, `body` and `url`. Replies SHALL be listed as their own entry, since Gitea does not expose the parent comment id. Without `review_id` the tool SHALL return the comments of every review of the PR, paging through `GET /repos/{owner}/{repo}/pulls/{number}/reviews` (50 per page) up to the last page or `MAX_PAGE` and fetching each review's comments with bounded concurrency (at most 4 requests in flight); with `review_id` it SHALL return only that review's comments. The tool SHALL return the envelope `{ comments }` in a single call (no pagination cursor in or out; the `MAX_PAGE` cap truncates silently) and SHALL NOT expose raw page numbers.

#### Scenario: List every thread of a pull request

- **WHEN** the user calls `list_review_comments({owner, repo, number: 25})`
- **THEN** the system SHALL page `GET /repos/{owner}/{repo}/pulls/25/reviews` until the last page or `MAX_PAGE`
- **AND** for each review with `comments_count > 0` SHALL `GET /repos/{owner}/{repo}/pulls/25/reviews/{id}/comments` with at most 4 requests in flight
- **AND** return `{ comments }` with one entry per comment, flattening all reviews

#### Scenario: List only one review's comments

- **WHEN** the user calls `list_review_comments({owner, repo, number: 25, review_id: 7})`
- **THEN** the system SHALL `GET /repos/{owner}/{repo}/pulls/25/reviews/7/comments`
- **AND** SHALL NOT request the reviews list

#### Scenario: Reply is listed as its own entry

- **WHEN** a thread has a reply
- **THEN** the reply SHALL appear as a separate entry with its own `id`
- **AND** its `review_id`, `path` and `line` SHALL match the thread it belongs to
- **AND** its `resolved` SHALL reflect its own `resolver` field (Gitea sets it only on the thread's first comment)

#### Scenario: Resolved state is computed, not raw

- **WHEN** a comment has `resolver` set
- **THEN** its entry SHALL have `resolved: true`
- **AND** when `resolver` is `null` the entry SHALL have `resolved: false`

#### Scenario: Pull request without review comments

- **WHEN** the PR has reviews but none with comments
- **THEN** the tool SHALL return `{ comments: [] }` as a successful result (not an error)
- **AND** SHALL NOT request any `reviews/{id}/comments`

#### Scenario: Comment on the old side or outdated

- **WHEN** a comment has no `position` (null)
- **THEN** its `line` SHALL be `null`
- **AND** the tool SHALL NOT invent a line number

#### Scenario: Comment Gitea could not anchor

- **WHEN** a comment has `position: 0`
- **THEN** its `line` SHALL be `null`
- **AND** the tool SHALL NOT report `0` as a line number

#### Scenario: Pull request not found

- **WHEN** the PR does not exist
- **THEN** the tool SHALL return `isError: true` with a message containing the PR number and "not found"

#### Scenario: Reviews span more than one page

- **WHEN** `GET /pulls/25/reviews` returns a full page with a next-page indicator
- **THEN** the tool SHALL request the following page and flatten the comments of every review across pages
- **AND** the response SHALL be the single `{ comments }` envelope combining both pages
- **AND** no raw page number SHALL appear in the tool output
