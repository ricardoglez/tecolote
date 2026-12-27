export abstract class TypedError extends Error {
  abstract readonly statusCode: number;
  abstract readonly kind: string;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }

  abstract toMessage(): string;
}

export class AuthError extends TypedError {
  readonly statusCode = 401;
  readonly kind = 'auth';

  toMessage(): string {
    return `Authentication failed. Check your GITEA_TOKEN. ${this.message}`;
  }
}

export class PermissionError extends TypedError {
  readonly statusCode = 403;
  readonly kind = 'permission';

  constructor(public readonly detail: string) {
    super(`You do not have permission to perform this action. Gitea: ${detail}`);
  }

  toMessage(): string {
    return this.message;
  }
}

export class RateLimitError extends TypedError {
  readonly statusCode = 429;
  readonly kind = 'rate-limit';

  constructor(public readonly retryAfter: number) {
    super(`Rate limit exceeded. Retry after ${retryAfter} seconds.`);
  }

  toMessage(): string {
    return this.message;
  }
}

export class NotFoundError extends TypedError {
  readonly statusCode = 404;
  readonly kind = 'not-found';

  toMessage(): string {
    return `Not found: ${this.message}`;
  }
}

export class ServerError extends TypedError {
  readonly kind = 'server';
  readonly statusCode: number;

  constructor(
    public readonly status: number,
    public readonly detail: string,
  ) {
    super(`Unexpected server error from Gitea: ${status} ${detail}`);
    this.statusCode = status;
  }

  toMessage(): string {
    return this.message;
  }
}

export class UnprocessableError extends TypedError {
  readonly kind = 'unprocessable';
  readonly statusCode = 422;

  constructor(public readonly detail: string) {
    super(`Gitea rechazó la solicitud: ${detail}`);
  }

  toMessage(): string {
    return this.message;
  }
}

export class TimeoutError extends TypedError {
  readonly statusCode = 408;
  readonly kind = 'timeout';

  constructor(
    public readonly url: string,
    public readonly timeoutSeconds: number,
  ) {
    super(`Request to Gitea at ${url} timed out after ${timeoutSeconds}s.`);
  }

  toMessage(): string {
    return this.message;
  }
}

export class ValidationError extends TypedError {
  readonly statusCode = 400;
  readonly kind = 'validation';

  toMessage(): string {
    return `Validation error: ${this.message}`;
  }
}
