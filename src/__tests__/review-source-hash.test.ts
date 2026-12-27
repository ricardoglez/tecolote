import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  buildReviewPackFromWorktree,
  computeReviewSourceHashFromWorktree,
} from '../review/pack.js';
import { CiState, PackVersion, type ReviewCi } from '../types/review.types.js';

const execFileAsync = promisify(execFile);

function run(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

const ci: ReviewCi = { state: CiState.NoChecks, total_count: 0, statuses: [] };

async function commitAll(dir: string, message: string): Promise<string> {
  await run(['add', '-A'], dir);
  await run(['commit', '--quiet', '-m', message], dir);
  return (await run(['rev-parse', 'HEAD'], dir)).stdout.trim();
}

interface Fixture {
  dir: string;
  baseSha: string;
  headSha: string;
  mergeBase: string;
}

/** Repo git real con un `src/app.ts` modificado entre base y head. */
async function makeFixture(opts: { policy?: boolean; openspec?: boolean }): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-srchash-'));
  await run(['init', '--quiet'], dir);
  await run(['config', 'user.email', 'test@example.com'], dir);
  await run(['config', 'user.name', 'Test'], dir);

  if (opts.policy) {
    await writeFile(
      join(dir, '.tecolote.yaml'),
      [
        'version: 1',
        'symbols: none',
        'limits:',
        '  max_files: 10',
        '  max_diff_lines: 1000',
        '',
      ].join('\n'),
      'utf8',
    );
  }
  if (opts.openspec) {
    await mkdir(join(dir, 'openspec', 'specs', 'capability'), { recursive: true });
    await writeFile(
      join(dir, 'openspec', 'specs', 'capability', 'spec.md'),
      ['## ADDED Requirements', '', '### Requirement: Evidencia', '', 'The system SHALL provide evidence.', ''].join(
        '\n',
      ),
      'utf8',
    );
  }

  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
  const baseSha = await commitAll(dir, 'base');

  await writeFile(join(dir, 'src', 'app.ts'), 'export const x = 2;\n', 'utf8');
  const headSha = await commitAll(dir, 'head');

  const mergeBase = (await run(['merge-base', baseSha, headSha], dir)).stdout.trim();

  return { dir, baseSha, headSha, mergeBase };
}

function sourceOptions(f: Fixture) {
  return {
    headDir: f.dir,
    mergeBase: f.mergeBase,
    repo: 'octo/test-repo',
    prNumber: 7,
    baseSha: f.baseSha,
    headSha: f.headSha,
  };
}

describe('computeReviewSourceHashFromWorktree vs buildReviewPackFromWorktree (v2)', () => {
  let withPolicy: Fixture;
  let bare: Fixture;

  beforeAll(async () => {
    withPolicy = await makeFixture({ policy: true, openspec: true });
    bare = await makeFixture({});
  });

  afterAll(async () => {
    await rm(withPolicy.dir, { recursive: true, force: true });
    await rm(bare.dir, { recursive: true, force: true });
  });

  it('con .tecolote.yaml y openspec/ produce exactamente el source_hash del pack v2 (ci arbitrario)', async () => {
    const source = await computeReviewSourceHashFromWorktree(sourceOptions(withPolicy));
    const pack = await buildReviewPackFromWorktree({
      ...sourceOptions(withPolicy),
      ci,
      packVersion: PackVersion.V2,
    });

    expect(pack.source_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(source.source_hash).toBe(pack.source_hash);
  });

  it('sin .tecolote.yaml ni openspec/ (policy missing, has_openspec false) también coincide con el pack v2', async () => {
    const source = await computeReviewSourceHashFromWorktree(sourceOptions(bare));
    const pack = await buildReviewPackFromWorktree({
      ...sourceOptions(bare),
      ci: { state: CiState.Success, total_count: 1, statuses: [] },
      packVersion: PackVersion.V2,
    });

    expect(source.source_hash).toBe(pack.source_hash);
  });

  it('el ci del pack v2 no afecta source_hash', async () => {
    const a = await buildReviewPackFromWorktree({
      ...sourceOptions(withPolicy),
      ci,
      packVersion: PackVersion.V2,
    });
    const b = await buildReviewPackFromWorktree({
      ...sourceOptions(withPolicy),
      ci: { state: CiState.Failure, total_count: 2, statuses: [] },
      packVersion: PackVersion.V2,
    });

    expect(a.source_hash).toBe(b.source_hash);
  });
});
