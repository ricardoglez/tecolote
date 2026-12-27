import type { ZodType } from 'zod';
import type { Client } from '../client.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** A single tool definition for the MCP server registry. */
export interface ToolDefinition<TArgs = unknown> {
  name: string;
  description: string;
  inputSchema: ZodType<TArgs>;
  inputJsonSchema: unknown;
  handler: (client: Client, args: TArgs) => Promise<CallToolResult>;
}
