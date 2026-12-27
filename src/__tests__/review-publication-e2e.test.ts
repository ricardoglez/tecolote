import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '../client.js';
import { getReviewPack } from '../tools/get-review-pack.js';
import { validateReviewTool } from '../tools/validate-review.js';
import { publishValidatedReview } from '../tools/publish-validated-review.js';
import { submitReview } from '../tools/submit-review.js';
import { renderReview } from '../review/render.js';
import { ReviewEvent } from '../types/client.types.js';
import {
  FindingCategory,
  FindingOrigin,
  PackVersion,
  ReviewSeverity,
  type ReviewPackV2,
} from '../types/review.types.js';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = (await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  })) as { stdout: string };
  return stdout.trim();
}

const OWNER = 'octo';
const REPO = 'test-repo';
const NUMBER = 7;
const PUBLISHER = 'tecolote-review';
const AUTHOR = 'octo';

interface PostedReview {
  id: number;
  event: string;
  body: string;
  commit_id?: string;
  comments?: Array<{ path: string; body: string; new_position?: number; old_position?: number }>;
  state: string;
  user: { login: string };
}

/** Servidor Gitea falso: API de PR/reviews/status/user + git dumb HTTP estático. */
interface Stub {
  server: Server;
  baseUrl: string;
  posts: PostedReview[];
  requests: string[];
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function startStub(servedRoot: string, refs: { headSha: string; baseSha: string }): Promise<Stub> {
  const posts: PostedReview[] = [];
  const requests: string[] = [];
  let nextId = 1;

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      requests.push(`${req.method} ${pathname}`);
      const api = '/api/v1';

      // ---- Gitea API ----
      if (pathname === `${api}/user`) {
        json(res, 200, { login: PUBLISHER });
        return;
      }
      if (req.method === 'GET' && pathname === `${api}/repos/${OWNER}/${REPO}/pulls/${NUMBER}`) {
        json(res, 200, {
          number: NUMBER,
          title: 'e2e',
          body: '',
          state: 'open',
          user: { login: AUTHOR },
          head: { sha: refs.headSha, ref: 'feature' },
          base: { sha: refs.baseSha, ref: 'main' },
        });
        return;
      }
      if (
        req.method === 'GET' &&
        pathname === `${api}/repos/${OWNER}/${REPO}/commits/${refs.headSha}/status`
      ) {
        json(res, 200, {
          state: 'success',
          total_count: 1,
          statuses: [
            { context: 'ci/build', status: 'success', description: 'ok', target_url: '' },
          ],
        });
        return;
      }
      if (req.method === 'GET' && pathname === `${api}/repos/${OWNER}/${REPO}/pulls/${NUMBER}/reviews`) {
        json(
          res,
          200,
          posts.map((review) => ({
            id: review.id,
            body: review.body,
            state: review.state,
            commit_id: review.commit_id ?? null,
            user: review.user,
          })),
        );
        return;
      }
      if (req.method === 'POST' && pathname === `${api}/repos/${OWNER}/${REPO}/pulls/${NUMBER}/reviews`) {
        const payload = JSON.parse(await readBody(req)) as {
          event?: string;
          body?: string;
          commit_id?: string;
          comments?: PostedReview['comments'];
        };
        const event = payload.event ?? 'COMMENT';
        const review: PostedReview = {
          id: nextId++,
          event,
          body: payload.body ?? '',
          commit_id: payload.commit_id,
          comments: payload.comments,
          state: event,
          user: { login: PUBLISHER },
        };
        posts.push(review);
        json(res, 200, {
          id: review.id,
          state: review.state,
          html_url: `http://127.0.0.1/pulls/${NUMBER}#review-${review.id}`,
        });
        return;
      }
      if (pathname.startsWith(`${api}/`)) {
        json(res, 404, { message: `unhandled ${req.method} ${pathname}` });
        return;
      }

      // ---- git dumb HTTP: archivos estáticos del repo bare ----
      const relative = pathname.replace(/^\/+/, '');
      if (relative.startsWith(`${OWNER}/${REPO}.git/`) && !relative.includes('..')) {
        const file = join(servedRoot, relative);
        if (existsSync(file)) {
          const data = await readFile(file);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(data);
          return;
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    })().catch((error: unknown) => {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(error));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, posts, requests });
    });
  });
}

describe('E2E: publicación validada (git real + stub HTTP de Gitea) (F3 1.5)', () => {
  let root: string;
  let servedRoot: string;
  let headSha: string;
  let baseSha: string;
  let stub: Stub;
  let client: Client;
  let appHeadSha256: string;
  const SEAL_BASE_URL = 'https://seals.example.com/tecolote/assets';
  const appLines = Array.from({ length: 15 }, (_, i) =>
    `linea-${i + 1 === 5 ? 'cinco-cambiada' : i + 1}`,
  );

  beforeAll(async () => {
    // La base del sello se inyecta como opción del pipeline (composition root),
    // no se lee de process.env en la ruta de publicación.
    root = await mkdtemp(join(tmpdir(), 'tecolote-e2e-publish-'));
    servedRoot = join(root, 'srv');
    const bare = join(servedRoot, OWNER, `${REPO}.git`);
    const seed = join(root, 'seed');
    await mkdir(join(servedRoot, OWNER), { recursive: true });
    await mkdir(join(seed, 'src'), { recursive: true });

    // Bare origin que servirá git dumb HTTP (update-server-info).
    await runGit(['init', '--bare', '--quiet', '-b', 'main', bare], root);
    // Repo semilla con main + feature.
    await runGit(['init', '--quiet', '-b', 'main', seed], root);
    await runGit(['config', 'user.email', 'e2e@example.com'], seed);
    await runGit(['config', 'user.name', 'E2E'], seed);
    await writeFile(
      join(seed, 'src', 'app.ts'),
      Array.from({ length: 15 }, (_, i) => `linea-${i + 1}`).join('\n'),
      'utf8',
    );
    await runGit(['add', '-A'], seed);
    await runGit(['commit', '--quiet', '-m', 'base'], seed);
    baseSha = await runGit(['rev-parse', 'HEAD'], seed);

    await runGit(['checkout', '--quiet', '-b', 'feature'], seed);
    await writeFile(join(seed, 'src', 'app.ts'), appLines.join('\n'), 'utf8');
    await writeFile(join(seed, 'src', 'nuevo.ts'), 'export const nuevo = 1;\n', 'utf8');
    appHeadSha256 = createHash('sha256').update(appLines.join('\n'), 'utf8').digest('hex');
    await runGit(['add', '-A'], seed);
    await runGit(['commit', '--quiet', '-m', 'head'], seed);
    headSha = await runGit(['rev-parse', 'HEAD'], seed);

    await runGit(['remote', 'add', 'origin', bare], seed);
    await runGit(['push', '--quiet', 'origin', 'main'], seed);
    await runGit(['push', '--quiet', 'origin', 'feature'], seed);
    await runGit(['update-server-info'], bare);

    stub = await startStub(servedRoot, { headSha, baseSha });
    client = new Client({ baseUrl: stub.baseUrl, token: 'test-token', retryDelayMs: 1 });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });

  it('get_review_pack v2 → validate_review → publish_validated_review publica byte a byte + marcador; repetir ⇒ already_published; submit_review sigue publicando', async () => {
    // 1) Pack v2 real (worktree clonado del bare por git dumb HTTP).
    const packResult = await getReviewPack(client, {
      owner: OWNER,
      repo: REPO,
      number: NUMBER,
      pack_version: PackVersion.V2,
    });
    expect(packResult.isError).toBeUndefined();
    const pack = JSON.parse(packResult.content[0].text) as ReviewPackV2;
    expect(typeof pack.source_hash).toBe('string');
    expect(typeof pack.evidence_hash).toBe('string');
    expect(pack.head_sha).toBe(headSha);
    expect(pack.changed_files.map((file) => file.path).sort()).toEqual([
      'src/app.ts',
      'src/nuevo.ts',
    ]);

    const review = {
      schema_version: '2',
      head_sha: headSha,
      source_hash: pack.source_hash,
      evidence_hash: pack.evidence_hash,
      findings: [],
      summary: 'Sin hallazgos en el cambio.',
      verification: 'Revisé el diff completo.',
    };

    // 2) validate_review v2 (read-only) acepta el Review contra el pack real.
    const validationResult = await validateReviewTool(client, {
      owner: OWNER,
      repo: REPO,
      number: NUMBER,
      review,
    });
    expect(validationResult.isError).toBeUndefined();
    const validation = JSON.parse(validationResult.content[0].text) as {
      valid: boolean;
      verdict: string;
      event: string;
      review: Parameters<typeof renderReview>[0];
    };
    expect(validation.valid).toBe(true);
    expect(validation.verdict).toBe('looks_good');
    expect(validation.event).toBe('comment');

    // 3) publish_validated_review: publica el body del renderer byte a byte + marcador.
    const publishedResult = await publishValidatedReview(client, {
      owner: OWNER,
      repo: REPO,
      number: NUMBER,
      review,
    }, { sealBaseUrl: SEAL_BASE_URL });
    expect(publishedResult.isError).toBeUndefined();
    const published = JSON.parse(publishedResult.content[0].text) as {
      status: string;
      review_id?: number;
      idempotency_key?: string;
      reasons: string[];
    };
    expect(published.status).toBe('submitted');
    expect(published.review_id).toBe(1);
    expect(typeof published.idempotency_key).toBe('string');

    const expectedBody = renderReview(validation.review, {
      changedFiles: pack.changed_files,
      sealBaseUrl: SEAL_BASE_URL,
    }).body;
    expect(stub.posts).toHaveLength(1);
    expect(stub.posts[0].body).toBe(
      `${expectedBody}\n\n<!-- tecolote-review:${published.idempotency_key} -->\n`,
    );
    expect(expectedBody).toContain('https://seals.example.com/tecolote/assets/seal-looks-good.svg');
    expect(stub.posts[0].event).toBe('COMMENT');
    // La publicación validada ancla al head revisado y el publisher sale del token (GET /user).
    expect(stub.posts[0].commit_id).toBe(headSha);
    expect(stub.posts[0].user.login).toBe(PUBLISHER);
    expect(stub.requests).toContain('GET /api/v1/user');

    // 4) Repetir: already_published con el mismo review_id y sin segundo POST.
    const repeatResult = await publishValidatedReview(client, {
      owner: OWNER,
      repo: REPO,
      number: NUMBER,
      review,
    }, { sealBaseUrl: SEAL_BASE_URL });
    const repeated = JSON.parse(repeatResult.content[0].text) as {
      status: string;
      review_id?: number;
    };
    expect(repeated.status).toBe('already_published');
    expect(repeated.review_id).toBe(published.review_id);
    expect(stub.posts).toHaveLength(1);

    // 5) submit_review sigue publicando como antes (primitiva directa).
    const directResult = await submitReview(client, {
      owner: OWNER,
      repo: REPO,
      number: NUMBER,
      event: ReviewEvent.Comment,
      body: 'nota directa',
    });
    expect(directResult.isError).toBeUndefined();
    const direct = JSON.parse(directResult.content[0].text) as {
      id: number;
      state: string;
    };
    expect(direct.id).toBe(2);
    expect(direct.state).toBe('COMMENT');
    expect(stub.posts).toHaveLength(2);
    expect(stub.posts[1].body).toBe('nota directa');

    // 6) Blocker con evidencia válida y author != publisher: la gate pide cambios
    //    (REQUEST_CHANGES) y el review también queda anclado al head.
    const blockerReview = {
      schema_version: '2',
      head_sha: headSha,
      source_hash: pack.source_hash,
      evidence_hash: pack.evidence_hash,
      findings: [
        {
          id: 'B-1',
          severity: ReviewSeverity.Blocker,
          category: FindingCategory.Correctness,
          origin: FindingOrigin.Agent,
          path: 'src/app.ts',
          start_line: 5,
          summary: 'La línea 5 quedó mal',
          evidence: [
            {
              path: 'src/app.ts',
              line: 5,
              quote: 'linea-cinco-cambiada',
              content_sha256: appHeadSha256,
              side: 'new',
            },
          ],
        },
      ],
    };
    const blockerResult = await publishValidatedReview(client, {
      owner: OWNER,
      repo: REPO,
      number: NUMBER,
      review: blockerReview,
    });
    expect(blockerResult.isError).toBeUndefined();
    const blocker = JSON.parse(blockerResult.content[0].text) as {
      status: string;
      review_id?: number;
      event?: string;
      verdict?: string;
      reasons: string[];
    };
    expect(blocker.status).toBe('submitted');
    expect(blocker.review_id).toBe(3);
    expect(blocker.event).toBe('request_changes');
    expect(blocker.verdict).toBe('changes_required');
    expect(blocker.reasons).toEqual([]);
    expect(stub.posts).toHaveLength(3);
    expect(stub.posts[2].event).toBe('REQUEST_CHANGES');
    expect(stub.posts[2].commit_id).toBe(headSha);
    expect(stub.posts[2].comments ?? []).toHaveLength(1);
    expect(stub.posts[2].comments?.[0].new_position).toBe(5);
  });
});
