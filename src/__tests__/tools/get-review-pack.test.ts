import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import { getReviewPack } from '../../tools/get-review-pack.js';
import { getReviewPackInputSchema } from '../../types/tools/get-review-pack.types.js';
import {
  CiState,
  CommandStatus,
  PackVersion,
  PolicyStatus,
  SymbolsProvider,
  SymbolsStatus,
  type BuildReviewPackInput,
  type ReviewPack,
} from '../../types/review.types.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';
const headSha = 'h'.repeat(40);
const baseSha = 'b'.repeat(40);

function makeClient(methods: { getPR?: ReturnType<typeof vi.fn>; getCommitStatus?: ReturnType<typeof vi.fn> } = {}) {
  return {
    getPR: methods.getPR ?? vi.fn(),
    getCommitStatus: methods.getCommitStatus ?? vi.fn(),
    getBaseUrl: () => 'https://gitea.example.com',
  } as unknown as Client;
}

function makePack(overrides: Partial<ReviewPack> = {}): ReviewPack {
  return {
    schema_version: 1,
    pack_version: PackVersion.V1,
    repo: `${owner}/${repo}`,
    pr_number: 7,
    head_sha: headSha,
    base_sha: baseSha,
    merge_base: baseSha,
    changed_files: [],
    specs: {
      has_openspec: false,
      status: CommandStatus.Skipped,
      requirements: [],
      validation: { status: CommandStatus.Skipped, exit_code: null, stdout: '', stderr: '' },
    },
    ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
    policy: {
      status: PolicyStatus.Missing,
      symbols: SymbolsProvider.None,
      checks: [],
      rules: [],
      limits: { max_files: 80, max_diff_lines: 3000 },
    },
    limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    coverage: { analyzers: [] },
    symbols: { status: SymbolsStatus.Skipped, provider: SymbolsProvider.None, confidence: null, reason: null },
    diagnostics: [],
    pack_hash: '0'.repeat(64),
    ...overrides,
  };
}

describe('getReviewPack', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.GITEA_BASE_URL = 'https://gitea.example.com';
    process.env.GITEA_TOKEN = 'test-token';
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('construye el pack y devuelve JSON con campos requeridos', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({
        number: 7,
        head: { sha: headSha, ref: 'feature' },
        base: { sha: baseSha, ref: 'main' },
      }),
      getCommitStatus: vi.fn().mockResolvedValue({
        sha: headSha,
        state: 'success',
        total_count: 1,
        statuses: [{ context: 'ci', status: 'success', description: 'ok', target_url: 'https://x' }],
      }),
    });
    const builder = vi.fn().mockResolvedValue(makePack());

    const result = await getReviewPack(client, { owner, repo, number: 7 }, {
      builder,
      baseUrl: 'https://gitea.example.com',
      token: 'test-token',
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.repo).toBe(`${owner}/${repo}`);
    expect(parsed.pr_number).toBe(7);
    expect(parsed.head_sha).toBe(headSha);
    expect(parsed.pack_hash).toMatch(/^[0-9a-f]{64}$/);

    expect(builder).toHaveBeenCalledTimes(1);
    const input = builder.mock.calls[0][0] as BuildReviewPackInput;
    expect(input.repo).toBe(`${owner}/${repo}`);
    expect(input.prNumber).toBe(7);
    expect(input.headSha).toBe(headSha);
    expect(input.baseSha).toBe(baseSha);
    expect(input.source).toBe('https://gitea.example.com/octo/test-repo.git');
    expect(input.ci.state).toBe('success');
    expect(input.token).toBe('test-token');
    expect(input.runChecks).toBe(false);
  });

  it('devuelve not-found con repo y número y no construye pack', async () => {
    const client = makeClient({
      getPR: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99'),
      ),
    });
    const builder = vi.fn();

    const result = await getReviewPack(client, { owner, repo, number: 99 }, builder);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
    expect(result.content[0].text).toContain(`${owner}/${repo}`);
    expect(builder).not.toHaveBeenCalled();
  });

  it('head_sha mismatch nombra ambos shas y no devuelve pack', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
    });
    const builder = vi.fn();

    const result = await getReviewPack(client, { owner, repo, number: 7, head_sha: 'deadbeef' }, builder);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('deadbeef');
    expect(result.content[0].text).toContain(headSha);
    expect(builder).not.toHaveBeenCalled();
  });

  it('CI caído no rompe el pack (state unavailable con detalle)', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/commits/x/status'),
      ),
    });
    const builder = vi.fn().mockResolvedValue(makePack());

    const result = await getReviewPack(client, { owner, repo, number: 7 }, builder);

    expect(result.isError).toBeUndefined();
    const input = builder.mock.calls[0][0] as BuildReviewPackInput;
    expect(input.ci.state).toBe(CiState.Unavailable);
    expect(input.ci.total_count).toBe(0);
    expect(input.ci.error).toContain('404');
  });

  it('rechaza head_sha vacío en el schema', () => {
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1, head_sha: '' }).success).toBe(false);
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1 }).success).toBe(true);
  });

  it('pack_version v2 llega al builder como packVersion (y sin arg no se rompe)', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 0, statuses: [] }),
    });
    const builder = vi.fn().mockResolvedValue(makePack());

    await getReviewPack(client, { owner, repo, number: 7, pack_version: PackVersion.V2 }, builder);
    await getReviewPack(client, { owner, repo, number: 7 }, builder);

    expect(builder).toHaveBeenCalledTimes(2);
    expect((builder.mock.calls[0][0] as BuildReviewPackInput).packVersion).toBe(PackVersion.V2);
    expect((builder.mock.calls[1][0] as BuildReviewPackInput).packVersion).toBeUndefined();
  });

  it('pack_version acepta v1/v2 y rechaza otros valores', () => {
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1, pack_version: 'v2' }).success).toBe(true);
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1, pack_version: 'v1' }).success).toBe(true);
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1, pack_version: 'v3' }).success).toBe(false);
  });

  it('run_checks es booleano opcional y pasa al builder (default false, true explícito)', async () => {
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1, run_checks: true }).success).toBe(true);
    expect(getReviewPackInputSchema.safeParse({ owner, repo, number: 1, run_checks: 'yes' }).success).toBe(false);

    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 0, statuses: [] }),
    });
    const builder = vi.fn().mockResolvedValue(makePack());

    await getReviewPack(client, { owner, repo, number: 7, run_checks: true }, builder);

    const input = builder.mock.calls[0][0] as BuildReviewPackInput;
    expect(input.runChecks).toBe(true);
  });

  it('deriva la fuente git del baseUrl del cliente cuando está disponible', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 0, statuses: [] }),
    });
    (client as unknown as { getBaseUrl: () => string }).getBaseUrl = () =>
      'https://client.example.com/api/v1';
    const builder = vi.fn().mockResolvedValue(makePack());

    await getReviewPack(client, { owner, repo, number: 7 }, builder);

    const input = builder.mock.calls[0][0] as BuildReviewPackInput;
    expect(input.source).toBe('https://client.example.com/octo/test-repo.git');
  });

  it('la tool ignora process.env y usa sólo las opciones inyectadas', async () => {
    const client = {
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 0, statuses: [] }),
    } as unknown as Client;
    const builder = vi.fn().mockResolvedValue(makePack());

    // process.env tiene valores envenenados (beforeEach); las opciones mandan.
    await getReviewPack(client, { owner, repo, number: 7 }, {
      builder,
      baseUrl: 'https://injected.example.com',
      token: 'injected-token',
    });

    const input = builder.mock.calls[0][0] as BuildReviewPackInput;
    expect(input.source).toBe('https://injected.example.com/octo/test-repo.git');
    expect(input.token).toBe('injected-token');
  });

  it('sin opciones inyectadas no lee GITEA_TOKEN del entorno (token undefined)', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 0, statuses: [] }),
    });
    const builder = vi.fn().mockResolvedValue(makePack());

    await getReviewPack(client, { owner, repo, number: 7 }, builder);

    const input = builder.mock.calls[0][0] as BuildReviewPackInput;
    expect(input.token).toBeUndefined();
    expect(input.source).toBe('https://gitea.example.com/octo/test-repo.git');
  });

  it('port sin getBaseUrl y sin baseUrl inyectada ⇒ error de tool nombrando baseUrl', async () => {
    const client = {
      getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
      getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 0, statuses: [] }),
    } as unknown as Client;
    const builder = vi.fn().mockResolvedValue(makePack());

    const result = await getReviewPack(client, { owner, repo, number: 7 }, builder);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('baseUrl');
    expect(builder).not.toHaveBeenCalled();
  });

  it('PR sin head/base sha devuelve error de tool en vez de rechazar', async () => {
    const client = makeClient({
      getPR: vi.fn().mockResolvedValue({ number: 7 }),
    });
    const builder = vi.fn();

    const result = await getReviewPack(client, { owner, repo, number: 7 }, builder);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('head or base');
    expect(builder).not.toHaveBeenCalled();
  });
});
