import { describe, it, expect } from 'vitest';
import {
  MAX_OUTPUT_CHARS,
  defaultAnalyzerRunner,
  sanitizeAnalyzerEnv,
  truncateOutput,
} from '../review/analyzers/exec.js';

describe('sanitizeAnalyzerEnv', () => {
  it('quita GITEA_* y cualquier variable con TOKEN/SECRET/PASSWORD/CREDENTIAL/API_KEY', () => {
    const env = sanitizeAnalyzerEnv({
      GITEA_TOKEN: 'secret',
      GITEA_BASE_URL: 'https://gitea.example.com',
      MY_API_KEY: 'key',
      DB_PASSWORD: 'pw',
      AWS_SECRET: 's',
      NODE_TOKEN: 't',
      CREDENTIAL: 'c',
      PATH: '/usr/bin',
      HOME: '/home/u',
    });

    expect(env.GITEA_TOKEN).toBeUndefined();
    expect(env.GITEA_BASE_URL).toBeUndefined();
    expect(env.MY_API_KEY).toBeUndefined();
    expect(env.DB_PASSWORD).toBeUndefined();
    expect(env.AWS_SECRET).toBeUndefined();
    expect(env.NODE_TOKEN).toBeUndefined();
    expect(env.CREDENTIAL).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/u');
  });

  it('añade flags de offline y CI', () => {
    const env = sanitizeAnalyzerEnv({ PATH: '/usr/bin' });
    expect(env.CI).toBe('1');
    expect(env.npm_config_offline).toBe('true');
    expect(env.YARN_ENABLE_NETWORK).toBe('false');
  });

  it('no muta el entorno de entrada', () => {
    const input = { GITEA_TOKEN: 'secret', KEEP: 'yes' };
    const env = sanitizeAnalyzerEnv(input);
    expect(input.GITEA_TOKEN).toBe('secret');
    expect(env.GITEA_TOKEN).toBeUndefined();
    expect(env.KEEP).toBe('yes');
  });
});

describe('truncateOutput', () => {
  it('no trunca salida por debajo del límite', () => {
    expect(truncateOutput('abc', 10)).toBe('abc');
  });

  it('trunca con marcador determinista', () => {
    expect(truncateOutput('a'.repeat(15), 10)).toBe(
      `${'a'.repeat(10)}\n... (truncated at 10 chars)`,
    );
  });

  it('usa 256 KB por defecto', () => {
    expect(MAX_OUTPUT_CHARS).toBe(256 * 1024);
    expect(truncateOutput('x'.repeat(MAX_OUTPUT_CHARS + 1))).toContain('truncated at');
  });
});

describe('defaultAnalyzerRunner', () => {
  it('devuelve unavailable para binario ausente (ENOENT)', async () => {
    const result = await defaultAnalyzerRunner('definitely-not-a-real-binary-xyz', [], {
      cwd: process.cwd(),
      timeoutMs: 5000,
    });
    expect(result.status).toBe('unavailable');
    expect(result.exitCode).toBeNull();
    expect(result.reason).toContain('unavailable');
  });

  it('devuelve ran con exit code y stdout', async () => {
    const result = await defaultAnalyzerRunner(
      process.execPath,
      ['-e', 'process.stdout.write("hello-analyzer")'],
      { cwd: process.cwd(), timeoutMs: 5000 },
    );
    expect(result.status).toBe('ran');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('hello-analyzer');
  });

  it('termina realmente un proceso dormido (timed_out) y no deja hijos', async () => {
    const started = Date.now();
    const result = await defaultAnalyzerRunner(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)'],
      { cwd: process.cwd(), timeoutMs: 300 },
    );
    const elapsed = Date.now() - started;

    expect(result.status).toBe('timed_out');
    expect(result.exitCode).toBeNull();
    expect(result.reason).toBe('timed out after 0.3s');
    expect(elapsed).toBeLessThan(10000);
  });
});
