import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { createWorktree, gitAuthEnv, withWorktree } from '../review/worktree.js';

const execFileAsync = promisify(execFile);

function run(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

async function revParse(cwd: string, ref = 'HEAD'): Promise<string> {
  const { stdout } = await run(['rev-parse', ref], cwd);
  return stdout.trim();
}

async function listScratchDirs(): Promise<string[]> {
  const entries = await readdir(tmpdir());
  return entries.filter((e) => e.startsWith('tecolote-review-'));
}

interface Fixture {
  dir: string;
  baseSha: string;
  headSha: string;
}

async function makeFixture(): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-fixture-'));
  await run(['init', '--quiet'], dir);
  await run(['config', 'user.email', 'test@example.com'], dir);
  await run(['config', 'user.name', 'Test'], dir);

  await writeFile(join(dir, 'a.txt'), 'base\n', 'utf8');
  await run(['add', 'a.txt'], dir);
  await run(['commit', '--quiet', '-m', 'base'], dir);
  const baseSha = await revParse(dir);

  await writeFile(join(dir, 'a.txt'), 'head\n', 'utf8');
  await run(['add', 'a.txt'], dir);
  await run(['commit', '--quiet', '-m', 'head'], dir);
  const headSha = await revParse(dir);

  return { dir, baseSha, headSha };
}

describe('createWorktree', () => {
  let fixture: Fixture;
  let tmpRoot: string;
  let previousTmpdir: string | undefined;

  beforeAll(async () => {
    previousTmpdir = process.env.TMPDIR;
    tmpRoot = await mkdtemp(join(tmpdir(), 'tecolote-tmp-'));
    process.env.TMPDIR = tmpRoot;
    fixture = await makeFixture();
  });

  afterAll(async () => {
    if (fixture?.dir) {
      await rm(fixture.dir, { recursive: true, force: true });
    }
    if (tmpRoot) {
      await rm(tmpRoot, { recursive: true, force: true });
    }
    if (previousTmpdir === undefined) {
      delete process.env.TMPDIR;
    } else {
      process.env.TMPDIR = previousTmpdir;
    }
  });

  it('clona en un directorio temporal, hace checkout del head y calcula merge-base', async () => {
    const ctx = await createWorktree({
      source: fixture.dir,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
    });

    expect(ctx.path).toContain('tecolote-review-');
    expect(ctx.mergeBase).toBe(fixture.baseSha);

    const content = await readFile(join(ctx.path, 'a.txt'), 'utf8');
    expect(content).toBe('head\n');
    expect(await revParse(ctx.path)).toBe(fixture.headSha);

    const exists = await readdir(ctx.path);
    expect(exists).toContain('a.txt');

    await ctx.cleanup();
    await expect(readFile(join(ctx.path, 'a.txt'), 'utf8')).rejects.toThrow();
  });

  it('limpia el directorio temporal cuando falla el checkout por sha inexistente', async () => {
    const before = await listScratchDirs();

    await expect(
      createWorktree({
        source: fixture.dir,
        baseSha: fixture.baseSha,
        headSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      }),
    ).rejects.toThrow();

    const after = await listScratchDirs();
    expect(after).toEqual(before);
  });

  it('no modifica el repositorio fuente', async () => {
    const headBefore = await revParse(fixture.dir);
    const contentBefore = await readFile(join(fixture.dir, 'a.txt'), 'utf8');

    const ctx = await createWorktree({
      source: fixture.dir,
      baseSha: fixture.baseSha,
      headSha: fixture.headSha,
    });
    await ctx.cleanup();

    expect(await revParse(fixture.dir)).toBe(headBefore);
    expect(await readFile(join(fixture.dir, 'a.txt'), 'utf8')).toBe(contentBefore);
    const status = await run(['status', '--porcelain'], fixture.dir);
    expect(status.stdout).toBe('');
  });

  it('withWorktree garantiza la limpieza incluso si el callback lanza', async () => {
    const before = await listScratchDirs();
    let capturedPath: string | null = null;

    await expect(
      withWorktree(
        { source: fixture.dir, baseSha: fixture.baseSha, headSha: fixture.headSha },
        async (ctx) => {
          capturedPath = ctx.path;
          throw new Error('boom');
        },
      ),
    ).rejects.toThrow('boom');

    expect(capturedPath).not.toBeNull();
    await expect(readFile(join(capturedPath as string, 'a.txt'), 'utf8')).rejects.toThrow();
    expect(await listScratchDirs()).toEqual(before);
  });

  it('no deja el token en .git/config y autentica por http.extraHeader (dumb HTTP local)', async () => {
    const secret = 'tok-secreto-123';
    const root = await mkdtemp(join(tmpdir(), 'tecolote-http-'));
    const bareDir = join(root, 'repo.git');
    const workDir = join(root, 'work');
    const receivedAuth: string[] = [];
    const server = createServer(async (req, res) => {
      const auth = req.headers.authorization;
      if (typeof auth === 'string') {
        receivedAuth.push(auth);
      }
      const pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
      const prefix = `/${basename(bareDir)}/`;
      if (!pathname.startsWith(prefix)) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const rel = pathname.slice(prefix.length);
      const filePath = join(bareDir, rel);
      try {
        const info = await stat(filePath);
        if (!info.isFile()) {
          res.statusCode = 404;
          res.end('not found');
          return;
        }
        res.statusCode = 200;
        res.end(await readFile(filePath));
      } catch {
        res.statusCode = 404;
        res.end('not found');
      }
    });

    let ctx: Awaited<ReturnType<typeof createWorktree>> | null = null;
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as AddressInfo).port;

      await run(['init', '--bare', '--quiet', bareDir]);
      await run(['symbolic-ref', 'HEAD', 'refs/heads/main'], bareDir);

      await mkdir(workDir, { recursive: true });
      await run(['init', '--quiet'], workDir);
      await run(['config', 'user.email', '[EMAIL]'], workDir);
      await run(['config', 'user.name', 'Test'], workDir);
      await writeFile(join(workDir, 'a.txt'), 'base\n', 'utf8');
      await run(['add', 'a.txt'], workDir);
      await run(['commit', '--quiet', '-m', 'base'], workDir);
      const baseSha = await revParse(workDir);
      await writeFile(join(workDir, 'a.txt'), 'head\n', 'utf8');
      await run(['add', 'a.txt'], workDir);
      await run(['commit', '--quiet', '-m', 'head'], workDir);
      const headSha = await revParse(workDir);
      await run(['push', '--quiet', bareDir, 'HEAD:refs/heads/main'], workDir);
      await run(['update-server-info'], bareDir);

      ctx = await createWorktree({
        source: `http://127.0.0.1:${port}/${basename(bareDir)}`,
        baseSha,
        headSha,
        token: secret,
      });

      const config = await readFile(join(ctx.path, '.git', 'config'), 'utf8');
      expect(config).not.toContain(secret);
      expect(config).not.toContain('extraHeader');
      expect(config).not.toContain('Authorization');

      const expectedAuth = `Basic ${Buffer.from(`${secret}:`).toString('base64')}`;
      expect(receivedAuth.length).toBeGreaterThan(0);
      expect(receivedAuth.every((h) => h === expectedAuth)).toBe(true);

      const remoteUrl = await run(['-C', ctx.path, 'remote', 'get-url', 'origin']);
      expect(remoteUrl.stdout.trim()).not.toContain(secret);
      expect(remoteUrl.stdout.trim()).toBe(
        `http://127.0.0.1:${port}/${basename(bareDir)}`,
      );
      expect(await readFile(join(ctx.path, 'a.txt'), 'utf8')).toBe('head\n');
    } finally {
      if (ctx) {
        await ctx.cleanup();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });

  it('recupera el head desde refs/pull/<n>/head si no es alcanzable por ramas', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'tecolote-pr-ref-'));
    try {
      await run(['init', '--quiet'], repo);
      await run(['config', 'user.email', 'test@example.com'], repo);
      await run(['config', 'user.name', 'Test'], repo);
      await writeFile(join(repo, 'a.txt'), 'base\n', 'utf8');
      await run(['add', 'a.txt'], repo);
      await run(['commit', '--quiet', '-m', 'base'], repo);
      const baseSha = await revParse(repo);

      await run(['checkout', '--detach', '--quiet'], repo);
      await writeFile(join(repo, 'a.txt'), 'pr head\n', 'utf8');
      await run(['add', 'a.txt'], repo);
      await run(['commit', '--quiet', '-m', 'pr head'], repo);
      const prHeadSha = await revParse(repo);
      await run(['update-ref', 'refs/pull/7/head', prHeadSha], repo);

      const ctx = await createWorktree({
        source: `file://${repo}`,
        baseSha,
        headSha: prHeadSha,
        prNumber: 7,
      });
      try {
        expect(ctx.headSha).toBe(prHeadSha);
        expect(await readFile(join(ctx.path, 'a.txt'), 'utf8')).toBe('pr head\n');
        expect(ctx.mergeBase).toBe(baseSha);
      } finally {
        await ctx.cleanup();
      }
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});

describe('gitAuthEnv', () => {
  const token = 'tok-secreto-123';
  const expectedValue = `Authorization: Basic ${Buffer.from(`${token}:`).toString('base64')}`;

  it('devuelve {} si no hay token', () => {
    expect(gitAuthEnv('https://gitea.example/repo.git')).toEqual({});
    expect(gitAuthEnv('https://gitea.example/repo.git', undefined)).toEqual({});
    expect(gitAuthEnv('https://gitea.example/repo.git', '')).toEqual({});
  });

  it('devuelve {} si la fuente no es http(s)', () => {
    expect(gitAuthEnv('file:///tmp/repo.git', token)).toEqual({});
    expect(gitAuthEnv('/tmp/repo.git', token)).toEqual({});
    expect(gitAuthEnv('ssh://git@example/repo.git', token)).toEqual({});
    expect(gitAuthEnv('git@example:repo.git', token)).toEqual({});
  });

  it('inyecta http.extraHeader por variables GIT_CONFIG_* para https/http', () => {
    expect(gitAuthEnv('https://gitea.example/repo.git', token)).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: expectedValue,
    });
    expect(gitAuthEnv('http://[IP_ADDRESS]:3000/repo.git', token)).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: expectedValue,
    });
  });
});
