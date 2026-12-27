import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSpecsSection, extractOpenSpecRequirements, normalizeVolatileOutput } from '../review/specs.js';
import {
  CommandStatus,
  RequirementSection,
  type CommandRunner,
  type CommandEvidence,
} from '../types/review.types.js';

const DELTA_SPEC = [
  '## ADDED Requirements',
  '',
  '### Requirement: Alpha',
  '',
  'The system SHALL do alpha.',
  '',
  '#### Scenario: one',
  '- **WHEN** x',
  '- **THEN** y',
  '',
  '### Requirement: Beta',
  'The system SHALL do beta.',
  '',
  '## MODIFIED Requirements',
  '',
  '### Requirement: Gamma',
  '',
  'Gamma body with two lines.',
  'Second line.',
  '',
].join('\n');

const MASTER_SPEC = [
  '## ADDED Requirements',
  '',
  '### Requirement: MasterOne',
  '',
  'Master body.',
  '',
].join('\n');

const NO_HEADINGS_SPEC = [
  '## Description',
  '',
  'No requirement headings here.',
  '',
].join('\n');

interface Fixture {
  dir: string;
  noOpenspecDir: string;
}

async function makeFixture(): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-specs-'));
  const deltaDir = join(dir, 'openspec', 'changes', 'my-change', 'specs', 'capability');
  const masterDir = join(dir, 'openspec', 'specs', 'master-cap');
  const noHeadingsDir = join(dir, 'openspec', 'changes', 'other', 'specs', 'empty-cap');

  await mkdir(deltaDir, { recursive: true });
  await mkdir(masterDir, { recursive: true });
  await mkdir(noHeadingsDir, { recursive: true });

  await writeFile(join(deltaDir, 'spec.md'), DELTA_SPEC, 'utf8');
  await writeFile(join(masterDir, 'spec.md'), MASTER_SPEC, 'utf8');
  await writeFile(join(noHeadingsDir, 'spec.md'), NO_HEADINGS_SPEC, 'utf8');

  const noOpenspecDir = await mkdtemp(join(tmpdir(), 'tecolote-no-specs-'));

  return { dir, noOpenspecDir };
}

describe('extractOpenSpecRequirements', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await makeFixture();
  });

  afterAll(async () => {
    await rm(fixture.dir, { recursive: true, force: true });
    await rm(fixture.noOpenspecDir, { recursive: true, force: true });
  });

  it('extrae requirements de deltas y specs maestros con anclas reales', async () => {
    const requirements = await extractOpenSpecRequirements(fixture.dir);

    expect(requirements).toHaveLength(4);

    const alpha = requirements[0];
    expect(alpha.name).toBe('Alpha');
    expect(alpha.text).toContain('The system SHALL do alpha.');
    expect(alpha.text).toContain('#### Scenario: one');
    expect(alpha.text).toContain('- **WHEN** x');
    expect(alpha.path).toBe('openspec/changes/my-change/specs/capability/spec.md');
    expect(alpha.line).toBe(3);
    expect(alpha.section).toBe(RequirementSection.Added);

    const beta = requirements[1];
    expect(beta.name).toBe('Beta');
    expect(beta.text).toBe('The system SHALL do beta.');
    expect(beta.section).toBe(RequirementSection.Added);

    const gamma = requirements[2];
    expect(gamma.name).toBe('Gamma');
    expect(gamma.text).toBe('Gamma body with two lines.\nSecond line.');
    expect(gamma.section).toBe(RequirementSection.Modified);

    const master = requirements[3];
    expect(master.name).toBe('MasterOne');
    expect(master.section).toBe(RequirementSection.Master);
    expect(master.path).toBe('openspec/specs/master-cap/spec.md');
  });

  it('ordena de forma determinista por path y línea (numérica)', async () => {
    const requirements = await extractOpenSpecRequirements(fixture.dir);
    const keys = requirements.map((r) => `${r.path}:${r.line}`);

    const sorted = [...requirements]
      .sort((a, b) => {
        if (a.path !== b.path) {
          return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
        }
        return a.line - b.line;
      })
      .map((r) => `${r.path}:${r.line}`);

    expect(keys).toEqual(sorted);
  });

  it('no inventa requirements en specs sin headings', async () => {
    const requirements = await extractOpenSpecRequirements(fixture.dir);
    const emptyCap = requirements.filter((r) => r.path.includes('empty-cap'));
    expect(emptyCap).toEqual([]);
  });

  it('devuelve [] sin openspec/', async () => {
    const requirements = await extractOpenSpecRequirements(fixture.noOpenspecDir);
    expect(requirements).toEqual([]);
  });
});

describe('buildSpecsSection', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await makeFixture();
  });

  afterAll(async () => {
    await rm(fixture.dir, { recursive: true, force: true });
    await rm(fixture.noOpenspecDir, { recursive: true, force: true });
  });

  function runnerFor(results: Record<string, CommandEvidence>): CommandRunner {
    return async (_bin, args) => {
      const key = args.join(' ');
      return (
        results[key] ??
        (key.startsWith('list') ? results.list : undefined) ??
        { status: CommandStatus.Ran, exit_code: 0, stdout: '', stderr: '' }
      );
    };
  }

  it('sin openspec/ devuelve has_openspec false, status skipped y evidencia vacía', async () => {
    const specs = await buildSpecsSection(fixture.noOpenspecDir);

    expect(specs.has_openspec).toBe(false);
    expect(specs.status).toBe(CommandStatus.Skipped);
    expect(specs.requirements).toEqual([]);
    expect(specs.validation).toEqual({
      status: CommandStatus.Skipped,
      exit_code: null,
      stdout: '',
      stderr: '',
    });
    expect(specs.list).toEqual({
      status: CommandStatus.Skipped,
      exit_code: null,
      stdout: '',
      stderr: '',
    });
  });

  it('sin env inyectado no adivina el binario: unavailable y no ejecuta el runner aunque process.env tenga TECOLOTE_OPENSPEC_BIN', async () => {
    const runner = vi.fn();
    const previous = process.env.TECOLOTE_OPENSPEC_BIN;
    process.env.TECOLOTE_OPENSPEC_BIN = '/usr/bin/true';
    try {
      const specs = await buildSpecsSection(fixture.dir, { runner });
      expect(specs.status).toBe(CommandStatus.Unavailable);
      expect(specs.validation.stderr).toContain('openspec environment not provided');
      expect(runner).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.TECOLOTE_OPENSPEC_BIN;
      else process.env.TECOLOTE_OPENSPEC_BIN = previous;
    }
  });

  it('registra validación exitosa con stdout real', async () => {
    const runner = runnerFor({
      'validate --all --strict': { status: CommandStatus.Ran, exit_code: 0, stdout: 'all valid', stderr: '' },
      list: { status: CommandStatus.Ran, exit_code: 0, stdout: '1 change', stderr: '' },
    });

    const specs = await buildSpecsSection(fixture.dir, { runner, env: process.env });

    expect(specs.has_openspec).toBe(true);
    expect(specs.status).toBe(CommandStatus.Ran);
    expect(specs.requirements).toHaveLength(4);
    expect(specs.validation).toMatchObject({ status: CommandStatus.Ran, exit_code: 0, stdout: 'all valid' });
    expect(specs.list).toMatchObject({ status: CommandStatus.Ran, exit_code: 0, stdout: '1 change' });
  });

  it('registra exit no cero tal cual y no lo presenta como éxito', async () => {
    const runner = runnerFor({
      'validate --all --strict': { status: CommandStatus.Ran, exit_code: 2, stdout: 'errors', stderr: '3 problems' },
      list: { status: CommandStatus.Ran, exit_code: 0, stdout: '1 change', stderr: '' },
    });

    const specs = await buildSpecsSection(fixture.dir, { runner, env: process.env });

    expect(specs.status).toBe(CommandStatus.Ran);
    expect(specs.validation.exit_code).toBe(2);
    expect(specs.validation.stderr).toBe('3 problems');
  });

  it('CLI ausente ⇒ status unavailable con razón y el resto del pack sigue', async () => {
    const unavailable: CommandEvidence = {
      status: CommandStatus.Unavailable,
      exit_code: null,
      stdout: '',
      stderr: '',
      error: 'openspec CLI unavailable: not found',
    };
    const runner = runnerFor({
      'validate --all --strict': unavailable,
      list: unavailable,
    });

    const specs = await buildSpecsSection(fixture.dir, { runner, env: process.env });

    expect(specs.status).toBe(CommandStatus.Unavailable);
    expect(specs.validation.status).toBe(CommandStatus.Unavailable);
    expect(specs.validation.exit_code).toBeNull();
    expect(specs.validation.error).toContain('unavailable');
    expect(specs.requirements).toHaveLength(4);
  });

  it('conserva stdout real y pide openspec list --sort name', async () => {
    const calls: string[] = [];
    const runner: CommandRunner = async (_bin, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'validate') {
        return { status: CommandStatus.Ran, exit_code: 0, stdout: 'all valid', stderr: '' };
      }
      return {
        status: CommandStatus.Ran,
        exit_code: 0,
        stdout: 'deterministic-review  just now\nbeta  5m ago\n',
        stderr: '',
      };
    };

    const specs = await buildSpecsSection(fixture.dir, { runner, env: process.env });

    expect(calls).toEqual(['validate --all --strict', 'list --sort name']);
    expect(specs.list?.stdout).toBe('deterministic-review  just now\nbeta  5m ago\n');
    expect(normalizeVolatileOutput('change A  just now\nchange B  5m ago')).toBe(
      'change A  <relative-time>\nchange B  <relative-time>',
    );
  });
});

describe('buildSpecsSection: resolución del binario openspec', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function makeExecutable(file: string): Promise<void> {
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await chmod(file, 0o755);
  }

  async function makeWorktree(): Promise<string> {
    const dir = await makeTempDir('tecolote-osc-worktree-');
    const masterDir = join(dir, 'openspec', 'specs', 'master-cap');
    await mkdir(masterDir, { recursive: true });
    await writeFile(join(masterDir, 'spec.md'), MASTER_SPEC, 'utf8');
    return dir;
  }

  function recordingRunner(calls: Array<{ bin: string; args: string[] }>): CommandRunner {
    return async (bin, args) => {
      calls.push({ bin, args });
      return { status: CommandStatus.Ran, exit_code: 0, stdout: 'ok', stderr: '' };
    };
  }

  afterAll(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('TECOLOTE_OPENSPEC_BIN override gana y el runner recibe esa ruta en validate y list', async () => {
    const worktree = await makeWorktree();
    const binDir = await makeTempDir('tecolote-osc-bin-');
    const bin = join(binDir, 'my-openspec');
    await makeExecutable(bin);

    const calls: Array<{ bin: string; args: string[] }> = [];
    const specs = await buildSpecsSection(worktree, {
      runner: recordingRunner(calls),
      env: { TECOLOTE_OPENSPEC_BIN: bin, HOME: binDir },
    });

    expect(specs.status).toBe(CommandStatus.Ran);
    expect(calls.map((c) => c.args[0])).toEqual(['validate', 'list']);
    expect(calls.every((c) => c.bin === bin)).toBe(true);
  });

  it('ignora un binario local en node_modules/.bin del worktree y usa el fallback openspec', async () => {
    const worktree = await makeWorktree();
    const localBin = join(worktree, 'node_modules', '.bin', 'openspec');
    await makeExecutable(localBin);

    const homeDir = await makeTempDir('tecolote-osc-home-');
    const absentPath = join(homeDir, 'no-such-path-dir');

    const calls: Array<{ bin: string; args: string[] }> = [];
    const unavailable: CommandEvidence = {
      status: CommandStatus.Unavailable,
      exit_code: null,
      stdout: '',
      stderr: '',
      error: 'openspec CLI unavailable: not found',
    };
    const runner: CommandRunner = async (bin, args) => {
      calls.push({ bin, args });
      return unavailable;
    };

    const specs = await buildSpecsSection(worktree, {
      runner,
      env: { PATH: absentPath, HOME: homeDir },
    });

    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.bin === 'openspec')).toBe(true);
    expect(calls.every((c) => c.bin !== localBin)).toBe(true);
    expect(specs.status).toBe(CommandStatus.Unavailable);
  });

  it('encuentra el binario global en PNPM_HOME fuera del PATH heredado', async () => {
    const worktree = await makeWorktree();
    const pnpmHome = await makeTempDir('tecolote-osc-pnpm-');
    const globalBin = join(pnpmHome, 'openspec');
    await makeExecutable(globalBin);
    const homeDir = await makeTempDir('tecolote-osc-home2-');
    const absentPath = join(homeDir, 'no-such-path-dir');

    const calls: Array<{ bin: string; args: string[] }> = [];
    const specs = await buildSpecsSection(worktree, {
      runner: recordingRunner(calls),
      env: { PATH: absentPath, HOME: homeDir, PNPM_HOME: pnpmHome },
    });

    expect(specs.status).toBe(CommandStatus.Ran);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.bin === globalBin)).toBe(true);
  });

  it('encuentra el binario global en ~/.local/share/pnpm fuera del PATH heredado', async () => {
    const worktree = await makeWorktree();
    const homeDir = await makeTempDir('tecolote-osc-home3-');
    const globalBin = join(homeDir, '.local', 'share', 'pnpm', 'openspec');
    await makeExecutable(globalBin);
    const absentPath = join(homeDir, 'no-such-path-dir');

    const calls: Array<{ bin: string; args: string[] }> = [];
    const specs = await buildSpecsSection(worktree, {
      runner: recordingRunner(calls),
      env: { PATH: absentPath, HOME: homeDir },
    });

    expect(specs.status).toBe(CommandStatus.Ran);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.bin === globalBin)).toBe(true);
  });

  it('sin candidatos usa fallback openspec y mantiene unavailable con requirements presentes', async () => {
    const worktree = await makeWorktree();
    const homeDir = await makeTempDir('tecolote-osc-home4-');
    const absentPath = join(homeDir, 'no-such-path-dir');

    const calls: Array<{ bin: string; args: string[] }> = [];
    const unavailable: CommandEvidence = {
      status: CommandStatus.Unavailable,
      exit_code: null,
      stdout: '',
      stderr: '',
      error: 'openspec CLI unavailable: not found',
    };
    const runner: CommandRunner = async (bin, args) => {
      calls.push({ bin, args });
      return unavailable;
    };

    const specs = await buildSpecsSection(worktree, {
      runner,
      env: { PATH: absentPath, HOME: homeDir },
    });

    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.bin === 'openspec')).toBe(true);
    expect(specs.has_openspec).toBe(true);
    expect(specs.status).toBe(CommandStatus.Unavailable);
    expect(specs.validation.status).toBe(CommandStatus.Unavailable);
    expect(specs.list.status).toBe(CommandStatus.Unavailable);
    expect(specs.requirements).toHaveLength(1);
    expect(specs.requirements[0].name).toBe('MasterOne');
  });
});
