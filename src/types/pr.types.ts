import { z } from 'zod';

/** Repository owner (user or organization) */
export const ownerField = z.string().min(1).describe('Repository owner (user or organization).');

/** Repository name */
export const repoField = z.string().min(1).describe('Repository name.');

/** Pull request number */
export const prNumberField = z.number().int().positive().describe('Pull request number.');

/** Required comment/description body */
export const bodyField = z.string().min(1).describe('Comment text.');

/** Optional body for create/edit operations */
export const bodyOptionalField = z.string().optional().describe('Optional pull request body or description.');

/** File path within a repository */
export const pathField = z.string().min(1).describe('File path within the repository.');

/** Line number in a file */
export const lineField = z.number().int().positive().describe('Line number in the file.');

/** PR state filter */
export const stateField = z.enum(['open', 'closed', 'all']).optional().describe('PR state filter. Defaults to open.');

/** Writable pull request state (the list-only "all" filter is not valid here) */
export enum PrState {
  Open = 'open',
  Closed = 'closed',
}

/** PR state for write operations */
export const prStateField = z.nativeEnum(PrState).optional().describe('New pull request state: open or closed.');

/** Opaque pagination cursor */
export const cursorField = z.string().optional().describe('Opaque cursor from a previous response to fetch the next page.');

/** Base schema for any tool that identifies a repository */
export const repoIdentifierSchema = z.object({
  owner: ownerField,
  repo: repoField,
});

/** Schema for tools that target a specific PR */
export const prIdentifierSchema = repoIdentifierSchema.extend({
  number: prNumberField,
});

/** Schema for tools that target a PR and require a body */
export const prWithBodySchema = prIdentifierSchema.extend({
  body: bodyField,
});
