/** Raw pull request shape from the Gitea REST API */
export interface ApiPullRequest {
  number: unknown;
  title: unknown;
  body?: unknown;
  state: unknown;
  user?: { login?: string } | null;
  base?: { ref?: string } | null;
  head?: { ref?: string } | null;
  html_url: unknown;
}
