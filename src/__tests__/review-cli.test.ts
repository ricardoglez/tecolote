import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { runReviewPackCli } from '../cli/review-pack.js';
import { PackVersion } from '../types/review.types.js';
import type { ReviewPackClient } from '../types/review.types.js';

const execFileAsync = promisify(execFile);

function run(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

interface Fixture {
  dir: string;
  baseSha: string;
  headSha: string;
}

async function makeFixture(): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-cli-'));
  await run(['init', '--quiet'], dir);
  await run(['config', 'user.email', 'test@example.com'], dir);
  await run(['config', 'user.name', 'Test'], dir);

  await writeFile(
    join(dir, '.tecolote.yaml'),
    ['version: 1', 'symbols: none', 'rules:', '  - "no secrets"', 'limits:', '  max_files: 10', '  max_diff_lines: 1000', ''].join('\n'),
    'utf8',
  );
  await mkdir(join(dir, 'openspec', 'specs', 'capability'), { recursive: true });
  await writeFile(
    join(dir, 'openspec', 'specs', 'capability', 'spec.md'),
    ['## ADDED Requirements', '', '### Requirement: Foo', '', 'The system SHALL foo.', ''].join('\n'),
    'utf8',
  );
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', 'index.ts'), 'export const n = 1;\n', 'utf8');
  await run(['add', '.'], dir);
  await run(['commit', '--quiet', '-m', 'base'], dir);
  const baseSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

  await writeFile(join(dir, 'src', 'index.ts'), 'export const n = 2;\n', 'utf8');
  await run(['add', 'src/index.ts'], dir);
  await run(['commit', '--quiet', '-m', 'head'], dir);
  const headSha = (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();

  return { dir, baseSha, headSha };
}

function makeClient(fixture: Fixture): ReviewPackClient {
  return {
    getPR: async () => ({
      number: 7,
      head: { sha: fixture.headSha, ref: 'feature' },
      base: { sha: fixture.baseSha, ref: 'main' },
    }),
    getCommitStatus: async () => ({
      sha: fixture.headSha,
      state: 'success',
      total_count: 1,
      statuses: [{ context: 'ci', status: 'success', description: 'ok', target_url: '' }],
    }),
  };
}

describe('runReviewPackCli', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await makeFixture();
  });

  afterAll(async () => {
    await rm(fixture.dir, { recursive: true, force: true });
  });

  it('construye e imprime un ReviewPack JSON válido contra un repo fixture', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];

    const code = await runReviewPackCli(
      ['--owner', 'octo', '--repo', 'test-repo', '--number', '7'],
      {
        source: fixture.dir,
        client: makeClient(fixture),
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      },
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);

    const pack = JSON.parse(stdout.join('\n'));
    expect(pack.repo).toBe('octo/test-repo');
    expect(pack.pr_number).toBe(7);
    expect(pack.head_sha).toBe(fixture.headSha);
    expect(pack.base_sha).toBe(fixture.baseSha);
    expect(pack.changed_files.map((f: { path: string }) => f.path)).toEqual(['src/index.ts']);
    expect(pack.specs.has_openspec).toBe(true);
    expect(pack.specs.requirements.length).toBeGreaterThanOrEqual(1);
    expect(pack.policy.status).toBe('valid');
    expect(pack.ci.state).toBe('success');
    expect(pack.limits).toBeDefined();
    expect(pack.coverage).toEqual({ analyzers: [] });
    expect(pack.symbols).toBeDefined();
    expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('--help imprime el uso y sale 0', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runReviewPackCli(['--help'], {
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    });

    expect(code).toBe(0);
    expect(stdout.join('\n')).toContain('Usage:');
    expect(stdout.join('\n')).toContain('--run-checks');
    expect(stderr).toEqual([]);
  });

  it('--pack-version v2 llega al builder y USAGE/ayuda menciona el flag', async () => {
    const builder = vi.fn().mockResolvedValue({ repo: 'octo/test-repo' });
    const base = ['--owner', 'octo', '--repo', 'test-repo', '--number', '7'];
    const noop = { stdout: () => {}, stderr: () => {} };

    await runReviewPackCli([...base, '--pack-version', 'v2'], {
      source: fixture.dir,
      client: makeClient(fixture),
      builder,
      ...noop,
    });

    expect(builder).toHaveBeenCalledTimes(1);
    expect(builder.mock.calls[0][0].packVersion).toBe(PackVersion.V2);

    const stdout: string[] = [];
    const code = await runReviewPackCli(['--help'], { stdout: (t) => stdout.push(t), stderr: () => {} });
    expect(code).toBe(0);
    expect(stdout.join('\n')).toContain('--pack-version');
  });

  it('--run-checks pasa runChecks al builder (default false)', async () => {
    const builder = vi.fn().mockResolvedValue({ repo: 'octo/test-repo' });
    const base = ['--owner', 'octo', '--repo', 'test-repo', '--number', '7'];
    const noop = { stdout: () => {}, stderr: () => {} };

    await runReviewPackCli(base, { source: fixture.dir, client: makeClient(fixture), builder, ...noop });
    await runReviewPackCli([...base, '--run-checks'], {
      source: fixture.dir,
      client: makeClient(fixture),
      builder,
      ...noop,
    });

    expect(builder).toHaveBeenCalledTimes(2);
    expect(builder.mock.calls[0][0].runChecks).toBe(false);
    expect(builder.mock.calls[1][0].runChecks).toBe(true);
  });

  it('opción desconocida sigue fallando con exit 2', async () => {
    const stderr: string[] = [];
    const code = await runReviewPackCli(
      ['--owner', 'octo', '--repo', 'test-repo', '--number', '7', '--bogus'],
      { stderr: (text) => stderr.push(text) },
    );

    expect(code).toBe(2);
    expect(stderr.join('\n')).toContain('Unknown option');
  });

  it('--pack-version v3 falla con exit 2 y Invalid --pack-version', async () => {
    const stderr: string[] = [];
    const code = await runReviewPackCli(
      ['--owner', 'octo', '--repo', 'test-repo', '--number', '7', '--pack-version', 'v3'],
      { stderr: (text) => stderr.push(text) },
    );

    expect(code).toBe(2);
    expect(stderr.join('\n')).toContain('Invalid --pack-version');
  });

  it('--pack-version sin valor falla con exit 2 y Invalid --pack-version', async () => {
    const stderr: string[] = [];
    const code = await runReviewPackCli(
      ['--owner', 'octo', '--repo', 'test-repo', '--number', '7', '--pack-version'],
      { stderr: (text) => stderr.push(text) },
    );

    expect(code).toBe(2);
    expect(stderr.join('\n')).toContain('Invalid --pack-version');
  });

  it('flags faltantes ⇒ exit no cero con mensaje a stderr', async () => {
    const stderr: string[] = [];
    const code = await runReviewPackCli(['--owner', 'octo'], {
      stderr: (text) => stderr.push(text),
    });

    expect(code).toBe(2);
    expect(stderr.join('\n')).toContain('Missing required flags');
  });

  it('head_sha mismatch ⇒ exit no cero nombrando ambos shas', async () => {
    const stderr: string[] = [];
    const code = await runReviewPackCli(
      ['--owner', 'octo', '--repo', 'test-repo', '--number', '7', '--head-sha', 'deadbeef'],
      { source: fixture.dir, client: makeClient(fixture), stderr: (text) => stderr.push(text) },
    );

    expect(code).toBe(1);
    expect(stderr.join('\n')).toContain('deadbeef');
    expect(stderr.join('\n')).toContain(fixture.headSha);
  });
});
