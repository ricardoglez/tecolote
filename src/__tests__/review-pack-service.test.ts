import { describe, it, expect, vi } from 'vitest';
import { ValidationError } from '../errors.js';
import { NotFoundError } from '../errors.js';
import { buildPack } from '../review/pack-service.js';
import { getReviewPack } from '../tools/get-review-pack.js';
import { runReviewPackCli } from '../cli/review-pack.js';
import {
  CiState,
  CommandStatus,
  PackVersion,
  PolicyStatus,
  SymbolsProvider,
  SymbolsStatus,
  type BuildReviewPackInput,
  type ReviewPack,
  type ReviewPackClient,
} from '../types/review.types.js';

const owner = 'octo';
const repo = 'test-repo';
const headSha = 'h'.repeat(40);
const baseSha = 'b'.repeat(40);

function makePack(): ReviewPack {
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
    ci: { state: CiState.Success, total_count: 1, statuses: [] },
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
  };
}

function makeClient(overrides: Partial<ReviewPackClient> = {}): ReviewPackClient {
  return {
    getPR: vi.fn().mockResolvedValue({ head: { sha: headSha }, base: { sha: baseSha } }),
    getCommitStatus: vi.fn().mockResolvedValue({ sha: headSha, state: 'success', total_count: 1, statuses: [] }),
    getBaseUrl: () => 'https://gitea.example.com',
    ...overrides,
  };
}

describe('ReviewPackService compartido (tool MCP vs CLI)', () => {
  it('para el mismo head, tool y CLI producen el pack byte-idéntico', async () => {
    const pack = makePack();
    const builder = vi.fn().mockResolvedValue(pack);
    const client = makeClient();

    const toolResult = await getReviewPack(client, { owner, repo, number: 7 }, {
      builder,
      token: 'tok',
    });

    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runReviewPackCli(
      ['--owner', owner, '--repo', repo, '--number', '7'],
      {
        client,
        builder,
        token: 'tok',
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      },
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toBe(toolResult.content[0].text);

    const toolInput = builder.mock.calls[0][0] as BuildReviewPackInput;
    const cliInput = builder.mock.calls[1][0] as BuildReviewPackInput;
    expect(cliInput).toEqual(toolInput);
  });

  it('pasa el env inyectado al builder (sin fallback a process.env)', async () => {
    const builder = vi.fn().mockResolvedValue(makePack());
    const env = { PATH: '/injected/bin' };
    await buildPack({ owner, repo, number: 7, token: 'tok', env }, { client: makeClient(), builder });
    expect((builder.mock.calls[0][0] as BuildReviewPackInput).env).toEqual(env);
  });

  it('el servicio devuelve errores tipados: head_sha mismatch y PR inexistente', async () => {
    const mismatch = buildPack(
      { owner, repo, number: 7, headSha: 'deadbeef' },
      { client: makeClient(), builder: vi.fn().mockResolvedValue(makePack()) },
    );
    await expect(mismatch).rejects.toBeInstanceOf(ValidationError);
    await expect(mismatch).rejects.toThrow(/head_sha mismatch/);

    const missing = buildPack(
      { owner, repo, number: 99 },
      {
        client: makeClient({ getPR: vi.fn().mockRejectedValue(new NotFoundError('pr 99')) }),
        builder: vi.fn(),
      },
    );
    await expect(missing).rejects.toBeInstanceOf(NotFoundError);
  });

  it('adaptadores traducen el error tipado a su superficie', async () => {
    const client = makeClient({ getPR: vi.fn().mockRejectedValue(new NotFoundError('pr 99')) });

    const result = await getReviewPack(client, { owner, repo, number: 99 }, { token: 'tok' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('#99');

    const stderr: string[] = [];
    const code = await runReviewPackCli(
      ['--owner', owner, '--repo', repo, '--number', '99'],
      { client, token: 'tok', stdout: () => {}, stderr: (text) => stderr.push(text) },
    );
    expect(code).toBe(1);
    expect(stderr.join('\n')).toContain('pr 99');
  });
});
