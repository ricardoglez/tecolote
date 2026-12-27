import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createServer } from '../index.js';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

describe('MCP Server Integration', () => {
  let server: Awaited<ReturnType<typeof createServer>>;
  let mcpClient: Client;

  beforeAll(() => {
    process.env.GITEA_BASE_URL = 'http://localhost:3000';
    process.env.GITEA_TOKEN = 'test-token';
    server = createServer();
  });

  afterAll(() => {
    delete process.env.GITEA_BASE_URL;
    delete process.env.GITEA_TOKEN;
  });

  beforeEach(async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    mcpClient = new Client(
      { name: 'test-client', version: '1.0.0' },
      { capabilities: {} },
    );

    await Promise.all([
      mcpClient.connect(clientTransport),
      server.server.connect(serverTransport),
    ]);
  });

  afterEach(async () => {
    await mcpClient.close();
  });

  it('should list every documented tool', async () => {
    const result = await mcpClient.listTools();

    const names = result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual([
      'approve_pr',
      'comment_pr',
      'create_pr',
      'get_cached_review',
      'get_commit_status',
      'get_pr',
      'get_pr_diff',
      'get_review_evidence',
      'get_review_pack',
      'inline_comment',
      'inline_suggestion',
      'list_prs',
      'list_review_comments',
      'publish_validated_review',
      'reject_pr',
      'reply_comment',
      'resolve_comment',
      'submit_review',
      'unresolve_comment',
      'update_pr',
      'validate_review',
    ]);
    expect(result.tools).toHaveLength(names.length);
  });

  it('should return non-empty descriptions for all tools', async () => {
    const result = await mcpClient.listTools();
    for (const tool of result.tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.description!.length).toBeGreaterThan(0);
    }
  });

  it('should have object inputSchema for all tools', async () => {
    const result = await mcpClient.listTools();
    for (const tool of result.tools) {
      expect(tool.inputSchema.type).toBe('object');
    }
  });

  it('should return validation error for missing required args', async () => {
    const result = await mcpClient.callTool({
      name: 'create_pr',
      arguments: { owner: 'test', repo: 'test' },
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]).toHaveProperty('text');
  });

  it('should return error for unknown tool name', async () => {
    const result = await mcpClient.callTool({
      name: 'unknown_tool',
      arguments: {},
    });

    expect(result.isError).toBe(true);
  });

  it('should handle 404 for non-existent PR', async () => {
    const result = await mcpClient.callTool({
      name: 'get_pr',
      arguments: { owner: 'test', repo: 'nonexistent', number: 99999 },
    });

    expect(result.isError).toBe(true);
  });
});
