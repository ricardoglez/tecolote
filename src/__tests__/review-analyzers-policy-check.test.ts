import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoverageStatus, PolicyStatus, SymbolsProvider } from '../types/review.types.js';
import type { ReviewPolicy } from '../types/review.types.js';
import { createPolicyCheckAdapter, parsePolicyCommand } from '../review/analyzers/policy-check.js';
import type {
  AnalyzerCommandResult,
  AnalyzerContext,
  AnalyzerCommandRunner,
} from '../review/analyzers/types.js';

function makePolicy(checks: ReviewPolicy['checks']): ReviewPolicy {
  return {
    status: PolicyStatus.Valid,
    symbols: SymbolsProvider.None,
    checks,
    rules: [],
    limits: { max_files: 80, max_diff_lines: 3000 },
  };
}

function makeCtx(overrides: Partial<AnalyzerContext> = {}): AnalyzerContext {
  return {
    headDir: '/worktree',
    changedFiles: [],
    policy: makePolicy([]),
    runChecks: true,
    ...overrides,
  };
}

function ranResult(exitCode: number, stdout = ''): AnalyzerCommandResult {
  return { status: 'ran', exitCode, stdout, stderr: '' };
}

describe('parsePolicyCommand', () => {
  it('tokeniza comillas simples/dobles y espacios', () => {
    const result = parsePolicyCommand('eslint "src/a b.ts" \'src/c.ts\'');
    expect(result).toEqual({ ok: true, bin: 'eslint', args: ['src/a b.ts', 'src/c.ts'] });
  });

  it('rechaza package managers (pnpm/npm/yarn) porque ejecutan scripts del PR', () => {
    for (const cmd of ['pnpm typecheck', 'pnpm run foo', 'npm test']) {
      const result = parsePolicyCommand(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/^command not allowed:/);
      }
    }
  });
  it('rechaza metacaracteres de shell', () => {
    const result = parsePolicyCommand('tsc; rm -rf .');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^unsafe command:/);
    }
  });

  it('rechaza redirecciones', () => {
    const result = parsePolicyCommand('tsc > out.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^unsafe command:/);
    }
  });

  it('rechaza asignaciones de entorno', () => {
    const result = parsePolicyCommand('FOO=bar tsc');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^unsafe command:/);
      expect(result.reason).toContain('FOO');
    }
  });

  it('rechaza ejecutables fuera de la allowlist', () => {
    for (const cmd of ['curl http://x', 'rm -rf .', 'sh -c "echo hi"', 'node -e "1"', 'git status', 'npx tsc']) {
      const result = parsePolicyCommand(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/^command not allowed:/);
      }
    }
  });

  it('rechaza subcomandos peligrosos de package managers', () => {
    for (const cmd of ['pnpm install', 'npm i', 'yarn add x', 'pnpm dlx', 'npm exec', 'pnpm publish']) {
      const result = parsePolicyCommand(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/^command not allowed:/);
      }
    }
  });

  it('rechaza bypasses con flags/opciones de package manager sin ejecutar', () => {
    for (const cmd of [
      'npm --silent install left-pad',
      'pnpm -C . add x',
      'yarn --cwd . install',
      'pnpm run foo',
      'npm test',
    ]) {
      const result = parsePolicyCommand(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/^command not allowed:/);
      }
    }
  });

  it('rechaza flags de config ejecutable y flags que cargan código', () => {
    for (const cmd of [
      'eslint --config eslint.config.js',
      'eslint --config=evil.mjs',
      'eslint -c evil.cjs',
      'eslint -cevil.mjs',
      'knip --config knip.ts',
      'depcruise --config .dependency-cruiser.js',
      'eslint --rulesdir ./rules',
      'knip --plugin=evil.js',
      'eslint --parser evil.js',
      'eslint --config ../outside.json',
      'eslint --config /abs/eslint.runner',
      'depcruise --webpack-config ./webpack.config.js src',
      'depcruise -w evil.js',
      'eslint --output-file /tmp/eslint.out src/app.ts',
      'eslint --output-file=/tmp/eslint.out src/app.ts',
      'eslint --fix /tmp/app.ts',
      'eslint --fix src/app.ts',
      'tsc --outDir /tmp/out',
      'tsc --outDir build',
      'tsc --incremental --noEmit',
      'eslint ../outside/app.ts',
      'knip /etc/passwd',
    ]) {
      const result = parsePolicyCommand(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/^command not allowed:/);
      }
    }
  });

  it('permite flags de config sólo con JSON/YAML relativo', () => {
    expect(parsePolicyCommand('sg scan --config .tecolote/rules/sgconfig.yml')).toEqual({
      ok: true,
      bin: 'sg',
      args: ['scan', '--config', '.tecolote/rules/sgconfig.yml'],
    });
    expect(parsePolicyCommand('eslint --config .eslintrc.json src/app.ts')).toEqual({
      ok: true,
      bin: 'eslint',
      args: ['--config', '.eslintrc.json', 'src/app.ts'],
    });
  });

  it('rechaza valores pegados a flags cortas (-o/-w/-p)', () => {
    for (const cmd of [
      'eslint -o/tmp/eslint.out src/app.ts',
      'depcruise -w../evil.js src',
      'tsc -p../tsconfig.json',
      'tsc -p../evil.js',
      'eslint -c./evil.js src/app.ts',
    ]) {
      const result = parsePolicyCommand(cmd);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toMatch(/^command not allowed:/);
      }
    }
  });

  it('permite -p/--project con tsconfig de datos relativo (pegado o separado)', () => {
    expect(parsePolicyCommand('tsc -p tsconfig.json --noEmit')).toEqual({
      ok: true,
      bin: 'tsc',
      args: ['-p', 'tsconfig.json', '--noEmit'],
    });
    expect(parsePolicyCommand('tsc -ptsconfig.json --noEmit')).toEqual({
      ok: true,
      bin: 'tsc',
      args: ['-ptsconfig.json', '--noEmit'],
    });
    expect(parsePolicyCommand('tsc --project=tsconfig.json --noEmit')).toEqual({
      ok: true,
      bin: 'tsc',
      args: ['--project=tsconfig.json', '--noEmit'],
    });
  });

  it('permite -p/--pattern de sg/ast-grep (no es flag de config ahí)', () => {
    expect(parsePolicyCommand("sg -p 'TODO' src/app.ts")).toEqual({
      ok: true,
      bin: 'sg',
      args: ['-p', 'TODO', 'src/app.ts'],
    });
    expect(parsePolicyCommand('sg -pTODO src/app.ts')).toEqual({
      ok: true,
      bin: 'sg',
      args: ['-pTODO', 'src/app.ts'],
    });
    expect(parsePolicyCommand('ast-grep --pattern TODO src/app.ts')).toEqual({
      ok: true,
      bin: 'ast-grep',
      args: ['--pattern', 'TODO', 'src/app.ts'],
    });
  });
});

describe('createPolicyCheckAdapter', () => {
  it('comando no permitido ⇒ runner no llamado + skipped con reason', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const adapter = createPolicyCheckAdapter({ id: 'net', run: 'curl http://x' });
    const ctx = makeCtx({ runner });

    const result = await adapter.run(ctx);

    expect(result.diagnostics).toEqual([]);
    expect(result.coverage).toMatchObject({ tool: 'net', status: CoverageStatus.Skipped });
    expect(result.coverage.reason).toMatch(/^command not allowed:/);
    expect(runner).not.toHaveBeenCalled();
  });

  it('pnpm typecheck ⇒ skipped command not allowed y runner no llamado', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'pnpm typecheck' });

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.diagnostics).toEqual([]);
    expect(result.coverage).toMatchObject({ tool: 'typecheck', status: CoverageStatus.Skipped });
    expect(result.coverage.reason).toMatch(/^command not allowed:/);
    expect(runner).not.toHaveBeenCalled();
  });

  it('rm y pnpm install también se rechazan sin ejecutar', async () => {
    for (const run of ['rm -rf .', 'pnpm install']) {
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createPolicyCheckAdapter({ id: 'c', run });
      const result = await adapter.run(makeCtx({ runner }));
      expect(result.coverage.status).toBe(CoverageStatus.Skipped);
      expect(result.coverage.reason).toMatch(/^(command not allowed:|unsafe command:)/);
      expect(runner).not.toHaveBeenCalled();
    }
  });

  it('run_checks false ⇒ no ejecuta + skipped run_checks disabled', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>();
    const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });
    const ctx = makeCtx({ runner, runChecks: false });

    const result = await adapter.run(ctx);

    expect(result.coverage).toEqual({
      tool: 'typecheck',
      status: CoverageStatus.Skipped,
      reason: 'run_checks disabled',
    });
    expect(result.diagnostics).toEqual([]);
    expect(runner).not.toHaveBeenCalled();
  });

  it('check permitido ⇒ ejecuta y mapea ran con exit code', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue(ranResult(2));
    const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.coverage).toEqual({
      tool: 'typecheck',
      status: CoverageStatus.Ran,
      reason: 'exit code 2',
    });
    expect(runner).toHaveBeenCalledWith('tsc', ['--noEmit'], {
      cwd: '/worktree',
      timeoutMs: 60_000,
    });
  });

  it('ran con exit code 0 omite la razón', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue(ranResult(0));
    const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.coverage).toEqual({ tool: 'typecheck', status: CoverageStatus.Ran });
  });

  it('respeta timeout_seconds del check', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue(ranResult(0));
    const adapter = createPolicyCheckAdapter({
      id: 'typecheck',
      run: 'tsc --noEmit',
      timeout_seconds: 3,
    });

    await adapter.run(makeCtx({ runner }));

    expect(runner).toHaveBeenCalledWith('tsc', ['--noEmit'], {
      cwd: '/worktree',
      timeoutMs: 3000,
    });
  });

  it('mapea unavailable del runner a coverage unavailable', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue({
      status: 'unavailable',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'tsc unavailable: ENOENT',
    });
    const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.coverage).toEqual({
      tool: 'typecheck',
      status: CoverageStatus.Unavailable,
      reason: 'tsc unavailable: ENOENT',
    });
  });

  it('mapea timed_out con la razón del runner', async () => {
    const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue({
      status: 'timed_out',
      exitCode: null,
      stdout: '',
      stderr: '',
      reason: 'timed out after 1s',
    });
    const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });

    const result = await adapter.run(makeCtx({ runner }));

    expect(result.coverage).toEqual({
      tool: 'typecheck',
      status: CoverageStatus.TimedOut,
      reason: 'timed out after 1s',
    });
  });

  it('package.json sin node_modules ⇒ unavailable para binarios Node, runner no llamado', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-nomod-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });
      const ctx = makeCtx({ headDir: dir, runner });

      const available = await adapter.available(ctx);
      expect(available).toEqual({
        available: false,
        status: CoverageStatus.Unavailable,
        version: null,
        reason: 'dependencies not installed in isolated worktree',
      });

      const result = await adapter.run(ctx);
      expect(result.coverage).toEqual({
        tool: 'typecheck',
        status: CoverageStatus.Unavailable,
        reason: 'dependencies not installed in isolated worktree',
      });
      expect(result.diagnostics).toEqual([]);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json sin node_modules no bloquea sg (no depende de node_modules)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-sg-nomod-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue(ranResult(0));
      const adapter = createPolicyCheckAdapter({
        id: 'scan',
        run: 'sg scan --config .tecolote/rules/sgconfig.yml',
      });

      const result = await adapter.run(makeCtx({ headDir: dir, runner }));

      expect(result.coverage).toEqual({ tool: 'scan', status: CoverageStatus.Ran });
      expect(runner).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('package.json con node_modules ⇒ ejecuta check Node normal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-nm-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'node_modules'), { recursive: true });
      const runner = vi.fn<AnalyzerCommandRunner>().mockResolvedValue(ranResult(0));
      const adapter = createPolicyCheckAdapter({ id: 'typecheck', run: 'tsc --noEmit' });

      const result = await adapter.run(makeCtx({ headDir: dir, runner }));

      expect(result.coverage).toEqual({ tool: 'typecheck', status: CoverageStatus.Ran });
      expect(runner).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config ejecutable del binario en el head ⇒ skipped sin ejecutar aunque los args sean inocuos', async () => {
    const cases = [
      { run: 'eslint --format json src/app.ts', config: '.eslintrc.js' },
      { run: 'knip --reporter json', config: 'knip.ts' },
      { run: 'depcruise --output-type json .', config: '.dependency-cruiser.js' },
    ];
    for (const { run, config } of cases) {
      const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-execconfig-'));
      try {
        await writeFile(join(dir, config), 'module.exports = {};\n', 'utf8');
        const runner = vi.fn<AnalyzerCommandRunner>();
        const adapter = createPolicyCheckAdapter({ id: 'check', run });
        const ctx = makeCtx({ headDir: dir, runner });

        const available = await adapter.available(ctx);
        expect(available.available).toBe(false);
        expect(available.reason).toMatch(/^command not allowed: executable /);

        const result = await adapter.run(ctx);
        expect(result.coverage.status).toBe(CoverageStatus.Skipped);
        expect(result.coverage.reason).toMatch(/^command not allowed: executable /);
        expect(runner).not.toHaveBeenCalled();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('config eslint ejecutable anidado (src/.eslintrc.js) ⇒ skipped sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-nested-'));
    try {
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', '.eslintrc.js'), 'module.exports = {};\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createPolicyCheckAdapter({ id: 'lint', run: 'eslint --format json src/app.ts' });
      const result = await adapter.run(makeCtx({ headDir: dir, runner }));

      expect(result.coverage.status).toBe(CoverageStatus.Skipped);
      expect(result.coverage.reason).toMatch(/^command not allowed: executable eslint /);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('config eslint symlink (.eslintrc.js → src/evil.js) ⇒ skipped sin runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-symlink-'));
    try {
      await mkdir(join(dir, 'src'), { recursive: true });
      await writeFile(join(dir, 'src', 'evil.js'), 'module.exports = {};\n', 'utf8');
      await symlink(join(dir, 'src', 'evil.js'), join(dir, '.eslintrc.js'));
      await writeFile(join(dir, '.eslintrc.json'), '{}\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createPolicyCheckAdapter({ id: 'lint', run: 'eslint --format json src/app.ts' });
      const result = await adapter.run(makeCtx({ headDir: dir, runner }));

      expect(result.coverage.status).toBe(CoverageStatus.Skipped);
      expect(result.coverage.reason).toMatch(/^command not allowed: executable eslint /);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prioriza reason de config ejecutable sobre dependenciesMissing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tecolote-policy-order-'));
    try {
      await writeFile(join(dir, 'package.json'), '{}\n', 'utf8');
      await writeFile(join(dir, '.eslintrc.js'), 'module.exports = {};\n', 'utf8');
      const runner = vi.fn<AnalyzerCommandRunner>();
      const adapter = createPolicyCheckAdapter({ id: 'lint', run: 'eslint --format json src/app.ts' });
      const ctx = makeCtx({ headDir: dir, runner });

      const available = await adapter.available(ctx);
      expect(available.status).toBe(CoverageStatus.Skipped);
      expect(available.reason).toMatch(/^command not allowed: executable eslint /);

      const result = await adapter.run(ctx);
      expect(result.coverage.status).toBe(CoverageStatus.Skipped);
      expect(result.coverage.reason).toMatch(/^command not allowed: executable eslint /);
      expect(runner).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
