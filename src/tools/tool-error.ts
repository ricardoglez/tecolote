import { NotFoundError, TypedError } from '../errors.js';
import type { McpResult } from '../types/mcp.types.js';

/** Wrap a success string into an MCP result */
export function ok(text: string): McpResult {
  return { content: [{ type: 'text', text }] };
}

/** Wrap an error into an MCP error result with consistent TypedError handling */
export function asToolError(error: unknown, context?: {
  notFoundMessage?: string;
}): McpResult {
  if (error instanceof NotFoundError) {
    return {
      content: [{ type: 'text', text: context?.notFoundMessage ?? 'Resource not found.' }],
      isError: true,
    };
  }

  if (error instanceof TypedError) {
    return { content: [{ type: 'text', text: error.toMessage() }], isError: true };
  }

  // For plain Error instances or unknown errors, surface the real message
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text', text: message }], isError: true };
}
