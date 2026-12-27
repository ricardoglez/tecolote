/** A text content item returned by an MCP tool. */
export interface McpTextContent {
  type: 'text';
  text: string;
}

/** Result shape compatible with the Model Context Protocol call-tool response. */
export interface McpResult {
  content: McpTextContent[];
  isError?: boolean;
}
