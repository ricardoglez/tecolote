import { describe, it, expect } from 'vitest';
import { AuthError, PermissionError, RateLimitError, NotFoundError, ServerError, TimeoutError, ValidationError } from '../errors.js';

describe('typed errors', () => {
  it('PermissionError extends Error with statusCode 403 and a permission message that does not blame the token', () => {
    const error = new PermissionError(
      'token does not have at least one of required scope(s), required=[write:issue]',
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(403);
    expect(error.kind).toBe('permission');
    expect(error.toMessage()).toMatch(/permission/i);
    expect(error.toMessage()).toContain('write:issue');
    expect(error.toMessage()).not.toMatch(/invalid or expired/i);
  });

  it('AuthError extends Error with statusCode 401 and a token-related message', () => {
    const error = new AuthError('bad token');
    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(401);
    expect(error.message).toBe('bad token');
    expect(error.toMessage()).toMatch(/authentication/i);
    expect(error.toMessage()).toMatch(/token/i);
  });

  it('RateLimitError extends Error with statusCode 429 and a retry-after message', () => {
    const error = new RateLimitError(60);
    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(429);
    expect(error.toMessage()).toMatch(/rate limit/i);
    expect(error.toMessage()).toMatch(/retry after/i);
  });

  it('NotFoundError extends Error with statusCode 404 and a not-found message', () => {
    const error = new NotFoundError('owner/repo');
    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(404);
    expect(error.toMessage()).toMatch(/not found/i);
  });

  it('ServerError extends Error with statusCode 500 and a server-error message', () => {
    const error = new ServerError(500, 'boom');
    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(500);
    expect(error.toMessage()).toMatch(/server error/i);
  });

  it('ValidationError extends Error with statusCode 400 and a validation message', () => {
    const error = new ValidationError('title is required');
    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(400);
    expect(error.toMessage()).toMatch(/validation/i);
  });

  it('TimeoutError extends Error con statusCode 408 y el mensaje exacto del spec', () => {
    const error = new TimeoutError('https://gitea.example.com/api/v1/repos/octo/x/pulls/1', 30);
    expect(error).toBeInstanceOf(Error);
    expect(error.statusCode).toBe(408);
    expect(error.kind).toBe('timeout');
    expect(error.toMessage()).toBe(
      'Request to Gitea at https://gitea.example.com/api/v1/repos/octo/x/pulls/1 timed out after 30s.',
    );
  });
});
