import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { delimiter, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  CommandStatus,
  RequirementSection,
  type BuildSpecsSectionOptions,
  type CommandEvidence,
  type CommandRunner,
  type DeclarativeSpecs,
  type ReviewRequirement,
  type ReviewSpecs,
} from '../types/review.types.js';

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;
/** Máximo de caracteres por stream de salida capturado (determinista). */
const MAX_OUTPUT_CHARS = 100_000;

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Recorta la salida de un comando a un máximo determinista. */
function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n... (truncated at ${MAX_OUTPUT_CHARS} chars)`;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Lista subdirectorios ordenados; devuelve `[]` si el directorio no existe. */
async function listDirs(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(comparePaths);
}

/**
 * Encuentra los `spec.md` bajo `openspec/changes/*\/specs/*\/spec.md` y
 * `openspec/specs/*\/spec.md` en orden determinista (path ascendente). No
 * recorre `openspec/changes/archive/` (patrón distinto, excluido por diseño).
 */
async function findSpecFiles(worktreeDir: string): Promise<string[]> {
  const files: string[] = [];
  const openspecDir = join(worktreeDir, 'openspec');

  const changesDir = join(openspecDir, 'changes');
  for (const change of await listDirs(changesDir)) {
    const specsDir = join(changesDir, change, 'specs');
    for (const capability of await listDirs(specsDir)) {
      const file = join(specsDir, capability, 'spec.md');
      if (await isFile(file)) {
        files.push(relative(worktreeDir, file).split(sep).join('/'));
      }
    }
  }

  const masterSpecsDir = join(openspecDir, 'specs');
  for (const capability of await listDirs(masterSpecsDir)) {
    const file = join(masterSpecsDir, capability, 'spec.md');
    if (await isFile(file)) {
      files.push(relative(worktreeDir, file).split(sep).join('/'));
    }
  }

  return files.sort(comparePaths);
}

/** Detecta un heading `## ADDED|MODIFIED|REMOVED Requirements`. */
function parseSectionHeading(line: string): RequirementSection | null {
  const match = /^##\s+(ADDED|MODIFIED|REMOVED)\s+Requirements\s*$/.exec(line);
  if (!match) {
    return null;
  }
  return match[1] as RequirementSection;
}

/**
 * Parsea un archivo `spec.md` y extrae cada `### Requirement: <name>` con su
 * cuerpo real (hasta el siguiente heading) y su ancla de línea. No inventa
 * requirements en archivos sin headings.
 */
function parseSpecFile(
  text: string,
  path: string,
  isDelta: boolean,
): ReviewRequirement[] {
  const lines = text.split('\n');
  const requirements: ReviewRequirement[] = [];
  let currentSection: RequirementSection | null = null;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const section = parseSectionHeading(line);
    if (section) {
      currentSection = section;
      i += 1;
      continue;
    }

    const requirement = /^###\s+Requirement:\s*(.+?)\s*$/.exec(line);
    if (requirement) {
      const name = requirement[1].trim();
      const lineNumber = i + 1;

      let j = i + 1;
      const bodyLines: string[] = [];
      // Corta sólo en headings de nivel 1–3 (`### Requirement:` / `## ...`);
      // los `#### Scenario:` son parte del criterio verificable del requirement.
      while (j < lines.length && !/^#{1,3}\s/.test(lines[j])) {
        bodyLines.push(lines[j]);
        j += 1;
      }
      const body = bodyLines.map((l) => l.trimEnd()).join('\n').trim();

      requirements.push({
        name,
        text: body,
        path,
        line: lineNumber,
        section: isDelta ? (currentSection ?? RequirementSection.Added) : RequirementSection.Master,
      });
      i = j;
      continue;
    }

    i += 1;
  }

  return requirements;
}

/**
 * Extrae todos los requirements OpenSpec del head (deltas + specs maestros) en
 * orden determinista (path/linea ascendente). Sin `openspec/` devuelve `[]`.
 */
export async function extractOpenSpecRequirements(
  worktreeDir: string,
): Promise<ReviewRequirement[]> {
  const files = await findSpecFiles(worktreeDir);
  const requirements: ReviewRequirement[] = [];
  for (const relPath of files) {
    const text = await readFile(join(worktreeDir, relPath), 'utf8');
    // `relPath` siempre usa `/`: los deltas viven bajo `openspec/changes/`.
    const isDelta = relPath.startsWith('openspec/changes/');
    requirements.push(...parseSpecFile(text, relPath, isDelta));
  }
  return requirements;
}

/**
 * Normaliza tiempos relativos volátiles en salidas de CLI (p. ej.
 * `openspec list` imprime `just now` → `5m ago`). Se usa sólo al construir el
 * payload canónico/hash; la evidencia guardada en `specs` conserva el stdout
 * real.
 */
export function normalizeVolatileOutput(text: string): string {
  return text.replace(
    /\b(?:just now|\d+\s*(?:[smhdw]\s+ago|(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago))\b/gi,
    '<relative-time>',
  );
}

/** Entorno de hijos sin secretos del proceso padre (p. ej. GITEA_TOKEN). */
function sanitizedChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      key.startsWith('GITEA_') ||
      /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY)$/i.test(key)
    ) {
      continue;
    }
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

/** Ejecutor por defecto: `execFile` con timeout, sin shell y env sanitizado. */
const defaultRunner: CommandRunner = async (bin, args, options) => {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      maxBuffer: MAX_BUFFER,
      env: sanitizedChildEnv(),
    });
    return {
      status: CommandStatus.Ran,
      exit_code: 0,
      stdout: truncateOutput(stdout),
      stderr: truncateOutput(stderr),
    };
  } catch (error) {
    const cause = error as {
      code?: string | number;
      stdout?: string;
      stderr?: string;
      message?: string;
      killed?: boolean;
      signal?: string;
    };
    const code = cause.code;

    // Binario ausente o no ejecutable: evidencia `unavailable`, el pack sigue.
    if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR') {
      return {
        status: CommandStatus.Unavailable,
        exit_code: null,
        stdout: '',
        stderr: '',
        error: `${bin} CLI unavailable: ${cause.message ?? String(code)}`,
      };
    }

    const killed = cause.killed === true || cause.signal === 'SIGTERM' || cause.signal === 'SIGKILL';
    const timeoutError = killed ? `timed out after ${options.timeoutMs / 1000}s` : undefined;

    // Ejecutado con exit != 0 (o terminado por timeout): se registra tal cual.
    return {
      status: CommandStatus.Ran,
      exit_code: typeof code === 'number' ? code : null,
      stdout: truncateOutput(cause.stdout ?? ''),
      stderr: truncateOutput(cause.stderr ?? cause.message ?? ''),
      ...(timeoutError !== undefined && { error: timeoutError }),
    };
  }
};

async function hasOpenspecDir(worktreeDir: string): Promise<boolean> {
  try {
    return (await stat(join(worktreeDir, 'openspec'))).isDirectory();
  } catch {
    return false;
  }
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) {
      return false;
    }
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function isExistingDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Directorios globales estándar de pnpm/npm para el SO actual. */
function globalBinDirs(env: NodeJS.ProcessEnv): string[] {
  const dirs: string[] = [];
  const home = env.HOME || env.USERPROFILE;

  if (env.PNPM_HOME) {
    dirs.push(env.PNPM_HOME);
  }
  if (env.NPM_CONFIG_PREFIX) {
    dirs.push(
      process.platform === 'win32'
        ? env.NPM_CONFIG_PREFIX
        : join(env.NPM_CONFIG_PREFIX, 'bin'),
    );
  }

  if (process.platform === 'win32') {
    if (env.APPDATA) {
      dirs.push(join(env.APPDATA, 'npm'));
    }
    if (env.LOCALAPPDATA) {
      dirs.push(join(env.LOCALAPPDATA, 'pnpm'));
    }
  } else {
    if (home) {
      dirs.push(join(home, '.local', 'share', 'pnpm'));
      dirs.push(join(home, '.local', 'bin'));
      dirs.push(join(home, '.npm-global', 'bin'));
      if (process.platform === 'darwin') {
        dirs.push(join(home, 'Library', 'pnpm'));
      }
    }
  }

  return dirs;
}

/**
 * Resuelve el ejecutable `openspec`: override explícito, PATH heredado y
 * directorios globales pnpm/npm existentes. Si nada resuelve, devuelve
 * `'openspec'` para conservar el error ENOENT → unavailable.
 */
async function resolveOpenspecBin(env: NodeJS.ProcessEnv): Promise<string> {
  const override = env.TECOLOTE_OPENSPEC_BIN;
  if (override && (await isExecutableFile(override))) {
    return override;
  }

  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = join(dir, 'openspec');
    if (await isExecutableFile(candidate)) {
      return candidate;
    }
  }

  for (const dir of globalBinDirs(env)) {
    if (!(await isExistingDir(dir))) {
      continue;
    }
    const candidate = join(dir, 'openspec');
    if (await isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return 'openspec';
}

/** Evidencia vacía para comandos no ejecutados (sin `openspec/`). */
function skippedEvidence(): CommandEvidence {
  return { status: CommandStatus.Skipped, exit_code: null, stdout: '', stderr: '' };
}

/**
 * Sección declarativa de OpenSpec: sólo lo que entra en `source_hash`
 * (`has_openspec` y `requirements`). No ejecuta el binario `openspec` ni
 * toca `status`/`validation`/`list`. Sin `openspec/` devuelve
 * `{ has_openspec: false, requirements: [] }`.
 */
export async function buildDeclarativeSpecsSection(
  worktreeDir: string,
): Promise<DeclarativeSpecs> {
  if (!(await hasOpenspecDir(worktreeDir))) {
    return { has_openspec: false, requirements: [] };
  }
  return { has_openspec: true, requirements: await extractOpenSpecRequirements(worktreeDir) };
}

/**
 * Construye la sección OpenSpec del pack: si existe `openspec/`, extrae los
 * requirements y ejecuta `openspec validate --all --strict` y `openspec list`;
 * si el CLI no existe, registra `unavailable` y sigue. Sin `openspec/`,
 * devuelve `has_openspec: false` con evidencia vacía (`skipped`).
 */
export async function buildSpecsSection(
  worktreeDir: string,
  options: BuildSpecsSectionOptions = {},
): Promise<ReviewSpecs> {
  const runner = options.runner ?? defaultRunner;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const declarative = await buildDeclarativeSpecsSection(worktreeDir);
  if (!declarative.has_openspec) {
    return {
      has_openspec: false,
      status: CommandStatus.Skipped,
      requirements: [],
      validation: skippedEvidence(),
      list: skippedEvidence(),
    };
  }

  if (options.env === undefined) {
    // Sin entorno inyectado no se adivina el binario: `unavailable` explícito.
    const evidence: CommandEvidence = {
      status: CommandStatus.Unavailable,
      exit_code: null,
      stdout: '',
      stderr: 'openspec environment not provided',
    };
    return {
      has_openspec: true,
      status: CommandStatus.Unavailable,
      requirements: declarative.requirements,
      validation: evidence,
      list: evidence,
    };
  }

  const openspecBin = await resolveOpenspecBin(options.env);
  const validation = await runner(openspecBin, ['validate', '--all', '--strict'], {
    cwd: worktreeDir,
    timeoutMs,
  });
  const list = await runner(openspecBin, ['list', '--sort', 'name'], {
    cwd: worktreeDir,
    timeoutMs,
  });

  const status =
    validation.status === CommandStatus.Unavailable && list.status === CommandStatus.Unavailable
      ? CommandStatus.Unavailable
      : CommandStatus.Ran;

  return { has_openspec: true, status, requirements: declarative.requirements, validation, list };
}
