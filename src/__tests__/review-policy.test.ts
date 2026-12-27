import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadPolicy, loadPolicyV2, parseYamlOrJson } from '../review/policy.js';
import { PolicyStatus, SymbolsProvider } from '../types/review.types.js';

const execFileAsync = promisify(execFile);

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

/** Repo git mínimo con un commit que contiene (o no) `.tecolote.yaml`. */
async function makePolicyGitRepo(content: string | null): Promise<{ dir: string; headSha: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-git-'));
  tmpDirs.push(dir);
  await runGit(['init', '--quiet'], dir);
  await runGit(['config', 'user.email', 'test@example.com'], dir);
  await runGit(['config', 'user.name', 'Test'], dir);
  await writeFile(join(dir, 'README.md'), 'x\n', 'utf8');
  if (content !== null) {
    await writeFile(join(dir, '.tecolote.yaml'), content, 'utf8');
  }
  await runGit(['add', '-A'], dir);
  await runGit(['commit', '--quiet', '-m', 'base'], dir);
  const headSha = (await runGit(['rev-parse', 'HEAD'], dir)).stdout.trim();
  return { dir, headSha };
}

const tmpDirs: string[] = [];

async function makePolicyDir(content: string | null): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-'));
  tmpDirs.push(dir);
  if (content !== null) {
    await writeFile(join(dir, '.tecolote.yaml'), content, 'utf8');
  }
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop() as string;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('loadPolicy', () => {
  it('carga una política válida con todos los campos', async () => {
    const dir = await makePolicyDir(
      [
        'version: 1',
        'symbols: codegraph',
        'checks:',
        '  - id: tsc',
        '    run: tsc --noEmit --pretty false',
        '    timeout_seconds: 120',
        '    changed_lines_only: true',
        'rules:',
        '  - no-any',
        '  - no-secrets',
        'limits:',
        '  max_files: 50',
        '  max_diff_lines: 1200',
      ].join('\n'),
    );

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Valid);
    expect(policy.symbols).toBe(SymbolsProvider.Codegraph);
    expect(policy.checks).toEqual([
      { id: 'tsc', run: 'tsc --noEmit --pretty false', timeout_seconds: 120, changed_lines_only: true },
    ]);
    expect(policy.rules).toEqual(['no-any', 'no-secrets']);
    expect(policy.limits).toEqual({ max_files: 50, max_diff_lines: 1200 });
  });

  it('aplica defaults cuando el archivo no existe (status missing, sin error)', async () => {
    const dir = await makePolicyDir(null);

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Missing);
    expect(policy.error).toBeUndefined();
    expect(policy.symbols).toBe(SymbolsProvider.None);
    expect(policy.checks).toEqual([]);
    expect(policy.rules).toEqual([]);
    expect(policy.limits).toEqual({ max_files: 80, max_diff_lines: 3000 });
  });

  it('acepta JSON como YAML válido', async () => {
    const dir = await makePolicyDir(
      JSON.stringify({
        version: 1,
        symbols: 'none',
        checks: [],
        rules: ['a'],
        limits: { max_files: 10, max_diff_lines: 100 },
      }),
    );

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Valid);
    expect(policy.rules).toEqual(['a']);
    expect(policy.limits).toEqual({ max_files: 10, max_diff_lines: 100 });
  });

  it('devuelve invalid con error y defaults ante YAML malformado', async () => {
    const dir = await makePolicyDir('version: 1\n  bad_indent: true\nrules: [');

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Invalid);
    expect(policy.error).toBeTruthy();
    expect(policy.symbols).toBe(SymbolsProvider.None);
    expect(policy.checks).toEqual([]);
    expect(policy.limits).toEqual({ max_files: 80, max_diff_lines: 3000 });
  });

  it('devuelve invalid para una versión no soportada', async () => {
    const dir = await makePolicyDir('version: 99\n');

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Invalid);
    expect(policy.error).toContain('unsupported version');
    expect(policy.error).toContain('99');
  });

  it('devuelve invalid para un campo desconocido', async () => {
    const dir = await makePolicyDir('version: 1\nsurprise: true\n');

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Invalid);
    expect(policy.error).toContain('unknown field: surprise');
  });

  it('devuelve invalid para un tipo incorrecto en limits', async () => {
    const dir = await makePolicyDir('version: 1\nlimits:\n  max_files: nope\n');

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Invalid);
    expect(policy.error).toContain('limits.max_files');
  });

  it('devuelve invalid si falta la versión', async () => {
    const dir = await makePolicyDir('symbols: none\n');

    const policy = await loadPolicy(dir);

    expect(policy.status).toBe(PolicyStatus.Invalid);
    expect(policy.error).toContain('version');
  });

  it('rechaza block scalars (|/>) fuera del subconjunto YAML v1 con error visible', async () => {
    for (const indicator of ['|', '|2-', '>+', '| # comment']) {
      const dir = await makePolicyDir(
        `version: 1\nchecks:\n  - id: x\n    run: ${indicator}\n      echo hi\n`,
      );

      const policy = await loadPolicy(dir);

      expect(policy.status).toBe(PolicyStatus.Invalid);
      expect(policy.error).toContain('Block scalars');
      expect(policy.checks).toEqual([]);
    }
  });
});

describe('loadPolicyV2', () => {
  it('guarda source_sha256 = SHA-256 de los bytes crudos del .tecolote.yaml', async () => {
    const raw = ['version: 1', 'symbols: none', 'rules:', '  - no-any', ''].join('\n');
    const { dir, headSha } = await makePolicyGitRepo(raw);

    const policy = await loadPolicyV2({ headDir: dir, headSha });

    expect(policy.status).toBe(PolicyStatus.Valid);
    expect(policy.source_sha256).toBe(sha256(raw));
    expect(policy.rules).toEqual(['no-any']);
  });

  it('sin .tecolote.yaml devuelve status missing con source_sha256 null', async () => {
    const { dir, headSha } = await makePolicyGitRepo(null);

    const policy = await loadPolicyV2({ headDir: dir, headSha });

    expect(policy.status).toBe(PolicyStatus.Missing);
    expect(policy.source_sha256).toBeNull();
    expect(policy.limits).toEqual({ max_files: 80, max_diff_lines: 3000 });
  });

  it('hasha el crudo aunque el YAML sea inválido (mismo error, distinto contenido ⇒ distinto hash)', async () => {
    const zero = 'version: 1\nlimits:\n  max_files: 0\n  max_diff_lines: 100\n';
    const negative = 'version: 1\nlimits:\n  max_files: -3\n  max_diff_lines: 100\n';
    const repoZero = await makePolicyGitRepo(zero);
    const repoNegative = await makePolicyGitRepo(negative);

    const a = await loadPolicyV2({ headDir: repoZero.dir, headSha: repoZero.headSha });
    const b = await loadPolicyV2({ headDir: repoNegative.dir, headSha: repoNegative.headSha });

    expect(a.status).toBe(PolicyStatus.Invalid);
    expect(b.status).toBe(PolicyStatus.Invalid);
    expect(a.error).toBe('limits.max_files must be a positive integer');
    expect(b.error).toBe(a.error);
    expect(a.source_sha256).toBe(sha256(zero));
    expect(b.source_sha256).toBe(sha256(negative));
    expect(a.source_sha256).not.toBe(b.source_sha256);
  });

  it('hasha el crudo también cuando el parseo YAML lanza (malformado)', async () => {
    const raw = 'version: 1\n  bad_indent: true\nrules: [';
    const { dir, headSha } = await makePolicyGitRepo(raw);

    const policy = await loadPolicyV2({ headDir: dir, headSha });

    expect(policy.status).toBe(PolicyStatus.Invalid);
    expect(policy.error).toBeTruthy();
    expect(policy.source_sha256).toBe(sha256(raw));
  });

  it('lee el blob del head, no el checkout (una edición sin commitear no cambia source_sha256)', async () => {
    const committed = ['version: 1', 'rules:', '  - no-any', ''].join('\n');
    const { dir, headSha } = await makePolicyGitRepo(committed);
    // El checkout local difiere del blob del head (p. ej. eol/filtros o edición sucia).
    await writeFile(join(dir, '.tecolote.yaml'), 'version: 1\nrules:\n  - otro-crlf\r\n', 'utf8');

    const policy = await loadPolicyV2({ headDir: dir, headSha });

    expect(policy.rules).toEqual(['no-any']);
    expect(policy.source_sha256).toBe(sha256(committed));
  });
});

describe('parseYamlOrJson', () => {
  it('parsea scalares y listas flow', () => {
    expect(parseYamlOrJson('version: 1\nrules: [a, b, c]\n')).toEqual({
      version: 1,
      rules: ['a', 'b', 'c'],
    });
  });

  it('parsea booleanos y números', () => {
    expect(parseYamlOrJson('version: 1\nflag: true\nn: 42\n')).toEqual({
      version: 1,
      flag: true,
      n: 42,
    });
  });
});

describe('goldens del lexer YAML único (yaml-lite, F5 1.4)', () => {
  it('comentarios: `#` abre comentario al inicio o tras espacio; dentro de comillas no', () => {
    expect(parseYamlOrJson('clave: valor # comento\n')).toEqual({ clave: 'valor' });
    expect(parseYamlOrJson('clave: a#b\n')).toEqual({ clave: 'a#b' });
    expect(parseYamlOrJson('clave: "a # b" # comento\n')).toEqual({ clave: 'a # b' });
    expect(parseYamlOrJson("clave: 'a # b'\n")).toEqual({ clave: 'a # b' });
    expect(parseYamlOrJson('# solo comentario\nclave: 1\n')).toEqual({ clave: 1 });
  });

  it('comillas: escapes en dobles y `\'\'` en simples', () => {
    expect(parseYamlOrJson('a: "linea\\nsiguiente\\tfin"\n')).toEqual({
      a: 'linea\nsiguiente\tfin',
    });
    expect(parseYamlOrJson('a: "comilla \\" interna"\n')).toEqual({ a: 'comilla " interna' });
    expect(parseYamlOrJson("a: 'it''s'\n")).toEqual({ a: "it's" });
  });

  it('listas y mappings flow con comas y `#` dentro de comillas', () => {
    expect(parseYamlOrJson('lista: [a, "b, c", \'#d\']\n')).toEqual({
      lista: ['a', 'b, c', '#d'],
    });
    expect(parseYamlOrJson('mapa: {k: v, q: "x, y"}\n')).toEqual({
      mapa: { k: 'v', q: 'x, y' },
    });
  });

  it('valores inválidos fallan claro (bloque, tabs, línea sin colon)', () => {
    expect(() => parseYamlOrJson('a: |\n  texto\n')).toThrow(/Block scalars/);
    expect(() => parseYamlOrJson('a:\n\tb: 1\n')).toThrow(/Tabs are not allowed/);
    expect(() => parseYamlOrJson('a: 1\nno-es-mapping\n')).toThrow(/Expected "key: value"/);
  });

  it('lista flow con comilla escapada y coma dentro de comillas no se parte (escape-aware)', () => {
    expect(parseYamlOrJson('lista: ["a\\",b", \'c\'\'d\']\n')).toEqual({
      lista: ['a",b', "c'd"],
    });
  });
});
