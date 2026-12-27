import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '../../client.js';
import { NotFoundError } from '../../errors.js';
import type { GetReviewEvidenceArgs } from '../../types/tools/get-review-evidence.types.js';
import { getReviewEvidence } from '../../tools/get-review-evidence.js';

const { withWorktreeMock, computeReviewSourceHashFromWorktreeMock } = vi.hoisted(() => ({
  withWorktreeMock: vi.fn(),
  computeReviewSourceHashFromWorktreeMock: vi.fn(),
}));

vi.mock('../../review/worktree.js', () => ({ withWorktree: withWorktreeMock }));
vi.mock('../../review/pack.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../review/pack.js')>();
  return { ...actual, computeReviewSourceHashFromWorktree: computeReviewSourceHashFromWorktreeMock };
});

const execFileAsync = promisify(execFile);

function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

function readBlobHash(dir: string, rev: string, path: string): Promise<string> {
  return execFileAsync('git', ['cat-file', 'blob', `${rev}:${path}`], {
    cwd: dir,
    encoding: 'buffer',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }).then((result) => createHash('sha256').update(result.stdout as Buffer).digest('hex'));
}

const owner = 'octo';
const repo = 'test-repo';
const SOURCE_HASH = 's'.repeat(64);

const HEAD_APP = Array.from({ length: 20 }, (_, i) => `head-${i + 1}`).join('\n');
const VIEJO = 'viejo-1\nviejo-2\nviejo-3';

function makeClient(pr: unknown): Client {
  return {
    getPR: vi.fn().mockResolvedValue(pr),
    getCommitStatus: vi.fn().mockResolvedValue({}),
    getBaseUrl: () => 'https://injected.example.com',
  } as unknown as Client;
}

describe('getReviewEvidence', () => {
  let repoDir: string;
  let headSha: string;
  let baseSha: string;
  let mergeBase: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), 'tecolote-evidence-tool-'));
    await runGit(['init', '--quiet'], repoDir);
    await runGit(['config', 'user.email', 'test@example.com'], repoDir);
    await runGit(['config', 'user.name', 'Test'], repoDir);
    await mkdir(join(repoDir, 'src'), { recursive: true });
    await writeFile(join(repoDir, 'src', 'app.ts'), Array.from({ length: 15 }, (_, i) => `base-${i + 1}`).join('\n'), 'utf8');
    await writeFile(join(repoDir, 'src', 'viejo.ts'), VIEJO, 'utf8');
    await runGit(['add', '-A'], repoDir);
    await runGit(['commit', '--quiet', '-m', 'base'], repoDir);
    baseSha = (await runGit(['rev-parse', 'HEAD'], repoDir)).stdout.trim();

    await writeFile(join(repoDir, 'src', 'app.ts'), HEAD_APP, 'utf8');
    await rm(join(repoDir, 'src', 'viejo.ts'));
    await runGit(['add', '-A'], repoDir);
    await runGit(['commit', '--quiet', '-m', 'head'], repoDir);
    headSha = (await runGit(['rev-parse', 'HEAD'], repoDir)).stdout.trim();
    mergeBase = (await runGit(['merge-base', baseSha, headSha], repoDir)).stdout.trim();
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    originalEnv = { ...process.env };
    process.env.GITEA_BASE_URL = 'https://gitea.example.com';
    process.env.GITEA_TOKEN = 'test-token';

    withWorktreeMock.mockReset();
    withWorktreeMock.mockImplementation(async (_options, fn) =>
      fn({
        path: repoDir,
        baseSha,
        headSha,
        mergeBase,
        cleanup: async () => {},
      }),
    );
    computeReviewSourceHashFromWorktreeMock.mockReset();
    computeReviewSourceHashFromWorktreeMock.mockResolvedValue({ source_hash: SOURCE_HASH });
  });

  afterAll(() => {
    process.env = originalEnv!;
  });

  function makePr() {
    return {
      number: 7,
      head: { sha: headSha, ref: 'feature' },
      base: { sha: baseSha, ref: 'main' },
    };
  }

  const ARGS = { owner, repo, number: 7 };

  it('rango new devuelve quote exacto, content_sha256 del head y raíz con identidad', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', side: 'new', line: 10, end_line: 12 }],
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.head_sha).toBe(headSha);
    expect(parsed.merge_base).toBe(mergeBase);
    expect(parsed.source_hash).toBe(SOURCE_HASH);
    expect(parsed.evidence).toHaveLength(1);
    expect(parsed.evidence[0]).toMatchObject({
      path: 'src/app.ts',
      side: 'new',
      line: 10,
      end_line: 12,
    });
    expect(parsed.evidence[0].quote).toBe('head-10\nhead-11\nhead-12');
    expect(parsed.evidence[0].content_sha256).toBe(
      await readBlobHash(repoDir, headSha, 'src/app.ts'),
    );
    expect(computeReviewSourceHashFromWorktreeMock).toHaveBeenCalledTimes(1);
    expect(computeReviewSourceHashFromWorktreeMock).toHaveBeenCalledWith({
      headDir: repoDir,
      mergeBase,
      repo: `${owner}/${repo}`,
      prNumber: 7,
      baseSha,
      headSha,
    });
    // La tool ya no hace llamadas HTTP de CI: sólo source-only.
    expect(client.getCommitStatus).not.toHaveBeenCalled();
  });

  it('ignora process.env: con el entorno envenenado usa token y source inyectados', async () => {
    const previousToken = process.env.GITEA_TOKEN;
    const previousBase = process.env.GITEA_BASE_URL;
    process.env.GITEA_TOKEN = 'env-poison';
    process.env.GITEA_BASE_URL = 'https://env-poison.example.com';
    try {
      const client = makeClient(makePr());
      const result = await getReviewEvidence(
        client,
        { ...ARGS, requests: [{ path: 'src/app.ts', side: 'new', line: 10 }] },
        { token: 'injected-token', baseUrl: 'https://injected.example.com' },
      );
      expect(result.isError).toBeUndefined();
      expect(withWorktreeMock.mock.calls[0][0]).toMatchObject({
        token: 'injected-token',
        source: 'https://injected.example.com/octo/test-repo.git',
      });
    } finally {
      if (previousToken === undefined) delete process.env.GITEA_TOKEN;
      else process.env.GITEA_TOKEN = previousToken;
      if (previousBase === undefined) delete process.env.GITEA_BASE_URL;
      else process.env.GITEA_BASE_URL = previousBase;
    }
  });

  it('adquiere el worktree por el reviewContext inyectado y libera el lease (review 367 F-2)', async () => {
    const dispose = vi.fn(async () => {});
    const acquire = vi.fn(async () => ({
      worktree: {
        path: repoDir,
        baseSha,
        headSha,
        mergeBase,
        cleanup: async () => {},
      },
      dispose,
    }));
    const client = makeClient(makePr());
    const result = await getReviewEvidence(
      client,
      { ...ARGS, requests: [{ path: 'src/app.ts', side: 'new', line: 10 }] },
      { reviewContext: { acquire } as never },
    );
    expect(result.isError).toBeUndefined();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire.mock.calls[0][0]).toMatchObject({ owner, repo, headSha });
    expect((acquire.mock.calls[0][0] as { worktree: unknown }).worktree).toMatchObject({
      baseSha,
      headSha,
      prNumber: 7,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(withWorktreeMock).not.toHaveBeenCalled();
  });

  it('side old de un archivo borrado responde contra el blob del merge-base', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/viejo.ts', side: 'old', line: 1, end_line: 2 }],
    });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.evidence[0].quote).toBe('viejo-1\nviejo-2');
    expect(parsed.evidence[0].content_sha256).toBe(
      await readBlobHash(repoDir, mergeBase, 'src/viejo.ts'),
    );
  });

  it('sin end_line devuelve end_line === line, quote de una línea y side new', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 10 }],
    });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.evidence[0]).toMatchObject({ side: 'new', line: 10, end_line: 10 });
    expect(parsed.evidence[0].quote).toBe('head-10');
  });

  it('rechaza path absoluto y path con .. (isError, sin evidencia devuelta)', async () => {
    const client = makeClient(makePr());

    const abs = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: '/etc/passwd', line: 1 }],
    });
    expect(abs.isError).toBe(true);
    expect(abs.content[0].text).toContain('/etc/passwd');

    const dotdot = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: '../fuera.txt', line: 1 }],
    });
    expect(dotdot.isError).toBe(true);
    expect(dotdot.content[0].text).toContain('fuera.txt');

    // Un path inseguro se rechaza antes de clonar o construir el source hash.
    expect(withWorktreeMock).not.toHaveBeenCalled();
    expect(computeReviewSourceHashFromWorktreeMock).not.toHaveBeenCalled();
  });

  it('rechaza los topes y rangos inválidos nombrando el límite/el dato', async () => {
    const client = makeClient(makePr());

    const many = await getReviewEvidence(client, {
      ...ARGS,
      requests: Array.from({ length: 51 }, () => ({ path: 'src/app.ts', line: 1 })),
    } as GetReviewEvidenceArgs);
    expect(many.isError).toBe(true);
    expect(many.content[0].text).toContain('exceeds the maximum of 50');

    const tooLong = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 1, end_line: 401 }],
    });
    expect(tooLong.isError).toBe(true);
    expect(tooLong.content[0].text).toContain('400');

    const inverted = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 5, end_line: 3 }],
    });
    expect(inverted.isError).toBe(true);
    expect(inverted.content[0].text).toContain('invalid range');

    const zero = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 0 }],
    } as GetReviewEvidenceArgs);
    expect(zero.isError).toBe(true);
    expect(zero.content[0].text).toContain('line');
    expect(zero.content[0].text).toContain('0');

    expect(computeReviewSourceHashFromWorktreeMock).not.toHaveBeenCalled();
  });

  it('path inexistente y línea fuera de rango devuelven error nombrando path/línea', async () => {
    const client = makeClient(makePr());

    const missing = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/no-existe.ts', line: 1 }],
    });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain('src/no-existe.ts');
    expect(missing.content[0].text).toContain('new');

    const outOfRange = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 9999 }],
    });
    expect(outOfRange.isError).toBe(true);
    expect(outOfRange.content[0].text).toContain('src/app.ts');
    expect(outOfRange.content[0].text).toContain('9999');
    expect(outOfRange.content[0].text).toContain('20 lines');
  });

  it('expected_head_sha distinto devuelve error nombrando el campo y ambos valores', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 1 }],
      expected_head_sha: 'a'.repeat(40),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('head_sha mismatch');
    expect(result.content[0].text).toContain('a'.repeat(40));
    expect(result.content[0].text).toContain(headSha);
    expect(withWorktreeMock).not.toHaveBeenCalled();
  });

  it('expected_source_hash distinto devuelve error nombrando el campo y ambos valores', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 1 }],
      expected_source_hash: 'f'.repeat(64),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('source_hash mismatch');
    expect(result.content[0].text).toContain('f'.repeat(64));
    expect(result.content[0].text).toContain(SOURCE_HASH);
  });

  it('expected_head_sha y expected_source_hash correctos devuelven éxito', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 1 }],
      expected_head_sha: headSha,
      expected_source_hash: SOURCE_HASH,
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.head_sha).toBe(headSha);
    expect(parsed.source_hash).toBe(SOURCE_HASH);
    expect(parsed.evidence[0].quote).toBe('head-1');
  });

  it('normaliza un path no canónico y devuelve la evidencia del blob canónico', async () => {
    const client = makeClient(makePr());

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: './src/app.ts', line: 10 }],
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.evidence[0].path).toBe('src/app.ts');
    expect(parsed.evidence[0].quote).toBe('head-10');
    expect(client.getCommitStatus).not.toHaveBeenCalled();
  });

  it('getPR rechazando NotFoundError devuelve error de tool con repo y número', async () => {
    const client = makeClient(makePr());
    (client.getPR as ReturnType<typeof vi.fn>).mockRejectedValue(
      new NotFoundError(`https://gitea.example.com/api/v1/repos/${owner}/${repo}/pulls/7`),
    );

    const result = await getReviewEvidence(client, {
      ...ARGS,
      requests: [{ path: 'src/app.ts', line: 1 }],
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('#7');
    expect(result.content[0].text).toContain(`${owner}/${repo}`);
    expect(withWorktreeMock).not.toHaveBeenCalled();
  });
});
