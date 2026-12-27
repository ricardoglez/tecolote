# review-threads Specification

## Purpose
Que un agente pueda leer los hilos de comentarios anclados al diff de un PR y responder dentro de ellos, para que la conversación de review ocurra donde el revisor la escribió (en la línea, dentro del hilo) y no en la línea de tiempo del PR.

## Requirements

### Requirement: List review comments

The system SHALL provide a tool `list_review_comments` returning each review comment with `id`, `review_id`, `path`, `line`, `author`, `resolved`, `created_at`, `body` and `url`. Replies SHALL be their own entry (Gitea gives no parent id). Without `review_id` it SHALL cover every review of the PR; with `review_id`, only that review's comments. It SHALL return the envelope `{ comments }` in a single call and SHALL NOT expose raw page numbers.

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

- **WHEN** `GET /pulls/25/reviews` returns a full page (a batch of `MAX_LIMIT` items)
- **THEN** the tool SHALL request the following page and flatten the comments of every review across pages
- **AND** the response SHALL be the single `{ comments }` envelope combining both pages
- **AND** no raw page number SHALL appear in the tool output

#### Scenario: Paging stops at MAX_PAGE

- **WHEN** `GET /pulls/25/reviews` keeps returning full pages beyond `MAX_PAGE`
- **THEN** the tool SHALL stop after `MAX_PAGE` pages and return the `{ comments }` collected so far
- **AND** the truncation SHALL be silent: no cursor, no error

### Requirement: Reply inside a review thread
The system SHALL provide a tool `reply_comment` that replies to an existing review comment by sending `POST /repos/{owner}/{repo}/pulls/{number}/comments/{comment_id}/replies` with the reply body. The reply SHALL be anchored to the same line as the parent comment.

#### Scenario: Reply to a thread
- **WHEN** the user calls `reply_comment({owner, repo, number: 25, comment_id: 101, body: "Corregido en el último commit"})`
- **THEN** the system SHALL `POST /repos/{owner}/{repo}/pulls/25/comments/101/replies` with body `{"body": "Corregido en el último commit"}`
- **AND** return `{ id, path, line, created_at, url }` of the created comment

#### Scenario: Reply payload carries only the body
- **WHEN** the request is built
- **THEN** the JSON payload SHALL contain only the `body` key
- **AND** SHALL NOT include `path`, `line`, `commit_id` or any threading field the endpoint does not accept

#### Scenario: Empty reply rejected before the request
- **WHEN** the user calls `reply_comment` with `body: ""`
- **THEN** the input validation SHALL fail
- **AND** no HTTP request SHALL be made

#### Scenario: Missing comment id
- **WHEN** the user calls `reply_comment` without `comment_id`
- **THEN** the input validation SHALL fail

#### Scenario: Comment does not exist
- **WHEN** Gitea answers 404 (`comment does not exist`)
- **THEN** the tool SHALL return `isError: true` with a message containing the comment id and "not found"
- **AND** SHALL NOT retry

#### Scenario: Token without scope
- **WHEN** Gitea answers 403
- **THEN** the tool SHALL return `isError: true` with the permission message from the client

### Requirement: Client contract for review threads
The system SHALL expose `listReviewComments(owner, repo, number, reviewId?)` and `replyReviewComment(owner, repo, number, commentId, body)` on `Client`, using the same pipeline as the other methods (auth headers, timeout, retry, typed errors).

#### Scenario: Both calls use the shared request pipeline
- **WHEN** `client.replyReviewComment` is called
- **THEN** `fetch` SHALL be called with method `POST` and the replies URL
- **AND** with `Authorization` and `Content-Type: application/json` headers
- **AND** a 201 response SHALL be parsed as JSON

#### Scenario: Typed errors
- **WHEN** the replies endpoint answers 403
- **THEN** the client SHALL throw `PermissionError`
- **AND** on 404 it SHALL throw `NotFoundError`

### Requirement: Tool registration
The system SHALL register `list_review_comments` and `reply_comment` in the MCP tool list with JSON input schemas derived from their Zod schemas, and SHALL route `tools/call` for both names.

#### Scenario: Both tools appear in tools/list
- **WHEN** a client calls `tools/list`
- **THEN** the response SHALL include `list_review_comments` and `reply_comment`
- **AND** `reply_comment`'s `inputSchema.required` SHALL contain `owner`, `repo`, `number`, `comment_id` and `body`
- **AND** `list_review_comments`'s `inputSchema.required` SHALL contain `owner`, `repo` and `number`
