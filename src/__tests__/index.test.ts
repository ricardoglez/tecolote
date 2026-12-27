import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { PACKAGE_VERSION } from '../version.js';

const EXPECTED_TOOL_NAMES = [
  'list_prs',
  'get_pr',
  'get_pr_diff',
  'get_commit_status',
  'get_review_evidence',
  'get_review_pack',
  'get_cached_review',
  'validate_review',
  'publish_validated_review',
  'create_pr',
  'update_pr',
  'comment_pr',
  'inline_comment',
  'inline_suggestion',
  'approve_pr',
  'reject_pr',
  'submit_review',
  'resolve_comment',
  'unresolve_comment',
  'list_review_comments',
  'reply_comment',
];

describe('server startup', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    vi.resetModules();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  async function createTestClient() {
    process.env.GITEA_BASE_URL = 'https://gitea.example.com';
    process.env.GITEA_TOKEN = 'test-token';

    const { createServer } = await import('../index.js');
    const { server } = createServer();

    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    return client;
  }

  it('fails to create the server without GITEA_TOKEN', async () => {
    process.env.GITEA_BASE_URL = 'https://gitea.example.com';
    delete process.env.GITEA_TOKEN;

    const { createServer } = await import('../index.js');
    expect(() => createServer()).toThrow('Missing GITEA_TOKEN');
  });

  it('fails to create the server without GITEA_BASE_URL', async () => {
    delete process.env.GITEA_BASE_URL;
    process.env.GITEA_TOKEN = 'test-token';

    const { createServer } = await import('../index.js');
    expect(() => createServer()).toThrow('Missing GITEA_BASE_URL');
  });

  it('announces the tecolote package name and version', async () => {
    const client = await createTestClient();

    const info = client.getServerVersion();

    expect(info?.name).toBe('tecolote');
    expect(info?.version).toBe(PACKAGE_VERSION);
  });

  it('registers all 21 tools', async () => {
    const client = await createTestClient();
    const response = await client.listTools();
    const names = response.tools.map((tool) => tool.name).sort();

    expect(names).toEqual([...EXPECTED_TOOL_NAMES].sort());
  });

  it('registers tools with non-empty descriptions', async () => {
    const client = await createTestClient();
    const response = await client.listTools();

    expect(response.tools.length).toBe(EXPECTED_TOOL_NAMES.length);
    for (const tool of response.tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.description?.length).toBeGreaterThan(0);
    }
  });

  it('lists each of the 21 tools exactly once, without duplicates', async () => {
    const client = await createTestClient();
    const response = await client.listTools();
    const names = response.tools.map((tool) => tool.name);

    expect(names).toHaveLength(EXPECTED_TOOL_NAMES.length);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());
  });

  it('returns an MCP error result (not a JSON-RPC error) when a tool handler throws', async () => {
    process.env.GITEA_BASE_URL = 'https://gitea.example.com';
    process.env.GITEA_TOKEN = 'test-token';

    const { createServer } = await import('../index.js');
    const explodingTool = {
      name: 'exploding_tool',
      description: 'A tool whose handler always throws.',
      inputSchema: z.object({}),
      inputJsonSchema: {},
      handler: async () => {
        throw new Error('boom');
      },
    };

    const { server } = createServer([explodingTool]);

    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    const result = await client.callTool({ name: 'exploding_tool', arguments: {} });

    expect(result.isError).toBe(true);
    expect(result.content[0]).toHaveProperty('text', expect.stringContaining('boom'));
  });
});

describe('publication store wiring (F6 T6.1)', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    vi.resetModules();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('sin TECOLOTE_PUBLICATION_STORE usa la tienda en memoria', async () => {
    delete process.env.TECOLOTE_PUBLICATION_STORE;
    const { resolvePublicationStore } = await import('../index.js');
    const store = resolvePublicationStore(process.env);
    store.begin('k');
    expect(store.get('k')?.state).toBe('submitting');
  });

  it('con TECOLOTE_PUBLICATION_STORE usa la tienda durable en esa ruta', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-idx-'));
    try {
      const filePath = join(dir, 'store.json');
      const { resolvePublicationStore } = await import('../index.js');
      const a = resolvePublicationStore({ ...process.env, TECOLOTE_PUBLICATION_STORE: filePath });
      a.begin('inflight');
      const b = resolvePublicationStore({ ...process.env, TECOLOTE_PUBLICATION_STORE: filePath });
      // El estado persistió y el submitting recuperado se lee como unknown.
      expect(b.get('inflight')?.state).toBe('unknown');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
