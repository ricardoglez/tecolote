import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ValidationError } from '../errors.js';
import {
  MAX_EVIDENCE_RANGE_LINES,
  MAX_EVIDENCE_REQUESTS,
  assertSafeEvidencePath,
  normalizeEvidenceRequests,
  readEvidenceEntries,
} from '../review/evidence.js';

const execFileAsync = promisify(execFile);

function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

function sha256(content: string): string {
  return createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');
}

describe('normalizeEvidenceRequests', () => {
  it('aplica defaults: side new y end_line = line', () => {
    const out = normalizeEvidenceRequests([{ path: 'a.ts', line: 5 }]);

    expect(out).toEqual([{ path: 'a.ts', side: 'new', line: 5, end_line: 5 }]);
  });

  it('conserva side old y end_line explícitos', () => {
    const out = normalizeEvidenceRequests([{ path: 'a.ts', line: 5, end_line: 9, side: 'old' }]);

    expect(out).toEqual([{ path: 'a.ts', side: 'old', line: 5, end_line: 9 }]);
  });

  it('rechaza una lista vacía de requests', () => {
    expect(() => normalizeEvidenceRequests([])).toThrow(ValidationError);
    expect(() => normalizeEvidenceRequests([])).toThrow('at least 1 request');
  });

  it('rechaza un path inseguro en la normalización (antes de tocar la red)', () => {
    expect(() => normalizeEvidenceRequests([{ path: '/etc/passwd', line: 1 }])).toThrow(
      /invalid path/,
    );
    expect(() => normalizeEvidenceRequests([{ path: '../fuera.txt', line: 1 }])).toThrow(
      /invalid path/,
    );
  });

  it('canonicaliza el path (normaliza ..// y ./) conservando los defaults', () => {
    expect(normalizeEvidenceRequests([{ path: 'src//index.ts', line: 3 }])).toEqual([
      { path: 'src/index.ts', side: 'new', line: 3, end_line: 3 },
    ]);
    expect(
      normalizeEvidenceRequests([{ path: './src/./app.ts', line: 3, end_line: 5, side: 'old' }]),
    ).toEqual([{ path: 'src/app.ts', side: 'old', line: 3, end_line: 5 }]);
  });

  it('rechaza un path que normaliza al directorio raíz (. o ./) o termina en /', () => {
    expect(() => normalizeEvidenceRequests([{ path: '.', line: 1 }])).toThrow(ValidationError);
    expect(() => normalizeEvidenceRequests([{ path: '.', line: 1 }])).toThrow(/invalid path/);
    expect(() => normalizeEvidenceRequests([{ path: './', line: 1 }])).toThrow(/invalid path/);
    expect(() => normalizeEvidenceRequests([{ path: 'src/', line: 1 }])).toThrow(/invalid path/);
    expect(() => normalizeEvidenceRequests([{ path: 'src//', line: 1 }])).toThrow(/invalid path/);
  });

  it('rechaza más de MAX_EVIDENCE_REQUESTS requests nombrando el límite', () => {
    const requests = Array.from({ length: MAX_EVIDENCE_REQUESTS + 1 }, () => ({
      path: 'a.ts',
      line: 1,
    }));

    expect(() => normalizeEvidenceRequests(requests)).toThrowError(ValidationError);
    expect(() => normalizeEvidenceRequests(requests)).toThrow(
      `requests: ${MAX_EVIDENCE_REQUESTS + 1} exceeds the maximum of ${MAX_EVIDENCE_REQUESTS} requests`,
    );
  });

  it('acepta exactamente MAX_EVIDENCE_REQUESTS requests', () => {
    const requests = Array.from({ length: MAX_EVIDENCE_REQUESTS }, () => ({
      path: 'a.ts',
      line: 1,
    }));

    expect(() => normalizeEvidenceRequests(requests)).not.toThrow();
    expect(normalizeEvidenceRequests(requests)).toHaveLength(MAX_EVIDENCE_REQUESTS);
  });

  it('rechaza end_line < line nombrando el rango', () => {
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 5, end_line: 3 }])).toThrow(
      'invalid range: a.ts lines 5-3',
    );
  });

  it('rechaza un rango mayor a MAX_EVIDENCE_RANGE_LINES nombrando el límite', () => {
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 1, end_line: 401 }])).toThrow(
      `range too long: a.ts lines 1-401 spans 401 lines (max ${MAX_EVIDENCE_RANGE_LINES})`,
    );
  });

  it('rechaza line < 1 nombrando el campo y el valor', () => {
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 0 }])).toThrowError(
      ValidationError,
    );
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 0 }])).toThrow(/line/);
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 0 }])).toThrow(/0/);
  });

  it('rechaza end_line < 1 nombrando el campo y el valor', () => {
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 1, end_line: 0 }])).toThrow(
      /end_line/,
    );
    expect(() => normalizeEvidenceRequests([{ path: 'a.ts', line: 1, end_line: 0 }])).toThrow(/0/);
  });

  it('rechaza un side desconocido nombrando el valor', () => {
    expect(() =>
      normalizeEvidenceRequests([{ path: 'a.ts', line: 1, side: 'both' as never }]),
    ).toThrow(/invalid side/);
    expect(() =>
      normalizeEvidenceRequests([{ path: 'a.ts', line: 1, side: 'both' as never }]),
    ).toThrow(/both/);
  });
});

describe('assertSafeEvidencePath', () => {
  it('acepta un path relativo normal', () => {
    expect(() => assertSafeEvidencePath('src/app.ts')).not.toThrow();
  });

  it('rechaza un path con .. aunque no escape del snapshot', () => {
    expect(() => assertSafeEvidencePath('src/../app.ts')).toThrow(ValidationError);
    expect(() => assertSafeEvidencePath('src/../app.ts')).toThrow(/invalid path/);
  });

  it('rechaza cualquier segmento .. antes de normalizar', () => {
    for (const path of [
      'src/../app.ts',
      'src/../package.json',
      '..',
      '../fuera.txt',
      'a/../../b',
      './../x',
    ]) {
      expect(() => assertSafeEvidencePath(path)).toThrow(ValidationError);
      expect(() => assertSafeEvidencePath(path)).toThrow(/invalid path/);
    }
  });

  it('rechaza el path vacío nombrando el path', () => {
    expect(() => assertSafeEvidencePath('')).toThrowError(ValidationError);
    expect(() => assertSafeEvidencePath('')).toThrow(/invalid path/);
  });

  it('rechaza un path con byte nulo', () => {
    expect(() => assertSafeEvidencePath('a\u0000b')).toThrow(/invalid path/);
  });

  it('rechaza un path absoluto nombrando el path', () => {
    expect(() => assertSafeEvidencePath('/etc/passwd')).toThrowError(ValidationError);
    expect(() => assertSafeEvidencePath('/etc/passwd')).toThrow(/etc\/passwd/);
  });

  it('rechaza un path que escapa con .. nombrando el path', () => {
    expect(() => assertSafeEvidencePath('../fuera.txt')).toThrow(/fuera\.txt/);
    expect(() => assertSafeEvidencePath('src/../../x')).toThrow(/x/);
  });
});

const BASE_APP = Array.from({ length: 15 }, (_, i) => `base-${i + 1}`).join('\n');
const HEAD_APP = Array.from({ length: 20 }, (_, i) => `head-${i + 1}`).join('\n');
const VIEJO = 'viejo-1\nviejo-2\nviejo-3';
const ONE_LINE = 'only-line';

describe('readEvidenceEntries', () => {
  let dir: string;
  let headSha: string;
  let mergeBase: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tecolote-evidence-'));
    await runGit(['init', '--quiet'], dir);
    await runGit(['config', 'user.email', 'test@example.com'], dir);
    await runGit(['config', 'user.name', 'Test'], dir);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'app.ts'), BASE_APP, 'utf8');
    await writeFile(join(dir, 'src', 'viejo.ts'), VIEJO, 'utf8');
    await writeFile(join(dir, 'empty.txt'), '', 'utf8');
    await writeFile(join(dir, 'one.txt'), ONE_LINE, 'utf8');
    await runGit(['add', '-A'], dir);
    await runGit(['commit', '--quiet', '-m', 'base'], dir);
    const baseSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();

    await writeFile(join(dir, 'src', 'app.ts'), HEAD_APP, 'utf8');
    await rm(join(dir, 'src', 'viejo.ts'));
    await runGit(['add', '-A'], dir);
    await runGit(['commit', '--quiet', '-m', 'head'], dir);
    headSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();
    mergeBase = (await runGit(['merge-base', baseSha, headSha], dir)).stdout.trim();
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('devuelve rango new con quote exacto y content_sha256 del blob del head', async () => {
    const entries = await readEvidenceEntries({
      headDir: dir,
      headSha,
      mergeBase,
      requests: [{ path: 'src/app.ts', side: 'new', line: 10, end_line: 12 }],
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      path: 'src/app.ts',
      side: 'new',
      line: 10,
      end_line: 12,
    });
    expect(entries[0].quote).toBe('head-10\nhead-11\nhead-12');
    expect(entries[0].content_sha256).toBe(sha256(HEAD_APP));
  });

  it('side old de un archivo borrado en head responde contra el merge-base', async () => {
    const entries = await readEvidenceEntries({
      headDir: dir,
      headSha,
      mergeBase,
      requests: [{ path: 'src/viejo.ts', side: 'old', line: 1, end_line: 2 }],
    });

    expect(entries[0].quote).toBe('viejo-1\nviejo-2');
    expect(entries[0].content_sha256).toBe(sha256(VIEJO));
  });

  it('lee el mismo blob para paths no canónicos y reporta el path canónico', async () => {
    for (const raw of ['src//app.ts', './src/./app.ts']) {
      const requests = normalizeEvidenceRequests([
        { path: raw, side: 'new', line: 10, end_line: 12 },
      ]);
      const entries = await readEvidenceEntries({ headDir: dir, headSha, mergeBase, requests });

      expect(entries[0].path).toBe('src/app.ts');
      expect(entries[0].quote).toBe('head-10\nhead-11\nhead-12');
      expect(entries[0].content_sha256).toBe(sha256(HEAD_APP));
    }
  });

  it('archivo vacío cuenta 0 líneas y lanza line out of range', async () => {
    await expect(
      readEvidenceEntries({
        headDir: dir,
        headSha,
        mergeBase,
        requests: [{ path: 'empty.txt', side: 'new', line: 1, end_line: 1 }],
      }),
    ).rejects.toThrow(/has 0 lines/);
  });

  it('archivo de 1 línea sin salto final cuenta 1 línea y devuelve esa línea', async () => {
    const entries = await readEvidenceEntries({
      headDir: dir,
      headSha,
      mergeBase,
      requests: [{ path: 'one.txt', side: 'new', line: 1, end_line: 1 }],
    });

    expect(entries[0].quote).toBe(ONE_LINE);
    expect(entries[0].content_sha256).toBe(sha256(ONE_LINE));
  });

  it('path sin blob en el lado pedido lanza error nombrando path y side', async () => {
    await expect(
      readEvidenceEntries({
        headDir: dir,
        headSha,
        mergeBase,
        requests: [{ path: 'src/no-existe.ts', side: 'new', line: 1, end_line: 1 }],
      }),
    ).rejects.toThrow('no blob at new for src/no-existe.ts');
  });

  it('línea fuera de rango lanza error nombrando path/líneas/cantidad', async () => {
    await expect(
      readEvidenceEntries({
        headDir: dir,
        headSha,
        mergeBase,
        requests: [{ path: 'src/app.ts', side: 'new', line: 9999, end_line: 9999 }],
      }),
    ).rejects.toThrow('line out of range: src/app.ts (new) has 20 lines, requested 9999-9999');
  });

  it('path inseguro lanza ValidationError nombrando el path', async () => {
    await expect(
      readEvidenceEntries({
        headDir: dir,
        headSha,
        mergeBase,
        requests: [{ path: '../fuera.txt', side: 'new', line: 1, end_line: 1 }],
      }),
    ).rejects.toThrow(/invalid path/);
  });
});
