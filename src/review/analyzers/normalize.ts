/**
 * Normalización compartida de diagnósticos de analizadores (F4):
 * paths relativos al head (con `/`), fingerprints deterministas, filtrado a
 * líneas cambiadas y orden/dedupe canónico.
 */

import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type {
  AnalyzerCoverage,
  ChangedFile,
  Diagnostic,
  LineRange,
} from '../../types/review.types.js';

/** Comparación determinista por código UTF-16, sin locale. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compara coberturas por `tool` (orden de código de caracteres). */
export function compareByTool(a: AnalyzerCoverage, b: AnalyzerCoverage): number {
  return compareStrings(a.tool, b.tool);
}

/** Devuelve true si el archivo existe (detección por filesystem, sin spawn). */
export async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Lee el valor de una clave de un JSON (p. ej. `knip`/`eslintConfig` en
 * `package.json`). Tolerante: archivo ausente o JSON inválido ⇒ `undefined`
 * (detección por filesystem, sin spawn y sin lanzar).
 */
export async function readJsonField(filePath: string, key: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined;
    }
    return (parsed as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** Normaliza `\` (Windows) y el separador local a `/`. */
export function normalizeSlashes(path: string): string {
  return path.split(sep).join('/').replace(/\\/g, '/');
}

/**
 * Normaliza el path de un diagnóstico al head:
 * - convierte separadores Windows/`\` a `/`;
 * - si es absoluto y cae bajo `headDir`, lo relativiza (sin prefijo `../`);
 * - en cualquier otro caso devuelve el path con `/`.
 */
export function normalizeDiagnosticPath(path: string, headDir: string): string {
  const slashed = normalizeSlashes(path);
  if (!isAbsolute(path)) {
    return slashed;
  }
  const rel = relative(headDir, path);
  if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) {
    return normalizeSlashes(rel);
  }
  return slashed;
}

/** SHA-256 determinista sobre `(tool, path, rule_id, line, end_line, severity, message)`. */
export function computeFingerprint(input: {
  tool: string;
  path: string;
  rule_id: string;
  line: number;
  end_line?: number;
  severity: string;
  message: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.tool,
        input.path,
        input.rule_id,
        input.line,
        input.end_line ?? null,
        input.severity,
        input.message,
      ]),
      'utf8',
    )
    .digest('hex');
}

/** True si `line` cae en alguno de los rangos (inclusivos). */
export function lineInRanges(line: number, ranges: LineRange[]): boolean {
  return ranges.some((range) => line >= range.start && line <= range.end);
}

/**
 * Devuelve el `start` de la primera `changed_line_ranges.new` del archivo cuyo
 * path normalizado coincide con `path`; `null` si el archivo no está cambiado o
 * no tiene rangos nuevos. Permite anclar diagnósticos file-level (sin línea
 * real) a la primera línea cambiada del archivo para que sobrevivan al filtro
 * de líneas cambiadas.
 */
export function firstChangedNewLine(changedFiles: ChangedFile[], path: string): number | null {
  const file = changedFiles.find((f) => f.path === path);
  if (!file) {
    return null;
  }
  const first = file.changed_line_ranges.new[0];
  return first === undefined ? null : first.start;
}

/**
 * True si el head declara dependencias de proyecto (`package.json`) pero no
 * tiene `node_modules` instalado (directorio o symlink que resuelva a
 * directorio). Sin `package.json` devuelve `false` (repo standalone sin deps).
 * Tolerante a ENOENT: `stat` sigue symlinks y se ignoran errores de acceso.
 */
export async function dependenciesMissing(headDir: string): Promise<boolean> {
  const packageJson = join(headDir, 'package.json');
  let hasPackageJson = false;
  try {
    hasPackageJson = (await stat(packageJson)).isFile();
  } catch {
    return false;
  }
  if (!hasPackageJson) {
    return false;
  }
  try {
    return !(await stat(join(headDir, 'node_modules'))).isDirectory();
  } catch {
    return true;
  }
}

/**
 * Filtra diagnósticos a líneas cambiadas: conserva sólo los cuyo `path` está en
 * `changedFiles` y cuya `line` cae en `changed_line_ranges.new` de ese archivo.
 */
export function filterToChangedLines(
  diagnostics: Diagnostic[],
  changedFiles: ChangedFile[],
): Diagnostic[] {
  return diagnostics.filter((diagnostic) => {
    const file = changedFiles.find((f) => f.path === diagnostic.path);
    if (!file) {
      return false;
    }
    return lineInRanges(diagnostic.line, file.changed_line_ranges.new);
  });
}

/** Clave de identidad completa de un diagnóstico (dedupe de duplicados exactos). */
function diagnosticKey(d: Diagnostic): string {
  return JSON.stringify([
    d.tool,
    d.rule_id,
    d.path,
    d.line,
    d.end_line ?? null,
    d.severity,
    d.message,
    d.fingerprint,
    d.exit_code,
  ]);
}

/** Comparación canónica por `(path, line, tool, rule_id, fingerprint)`. */
function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  const fields: Array<[string | number, string | number]> = [
    [a.path, b.path],
    [a.line, b.line],
    [a.tool, b.tool],
    [a.rule_id, b.rule_id],
    [a.fingerprint, b.fingerprint],
  ];
  for (const [left, right] of fields) {
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
  }
  return 0;
}

/** Basenames de configs ejecutables de ESLint (raíz o anidadas). */
const EXECUTABLE_ESLINT_CONFIG_NAMES = new Set([
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.mjs',
  '.eslintrc.ts',
  'eslint.config.js',
  'eslint.config.cjs',
  'eslint.config.mjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
]);

/** Basenames de configs de datos de ESLint (legacy, raíz o anidadas; `package.json` por `eslintConfig`). */
const ESLINT_DATA_CONFIG_NAMES = new Set([
  '.eslintrc',
  '.eslintrc.json',
  '.eslintrc.yaml',
  '.eslintrc.yml',
  'package.json',
]);

/** Recorre el árbol del head sin spawn ni seguir symlinks; devuelve paths relativos. */
async function walkEslintTree(
  headDir: string,
  match: (entry: Dirent) => boolean,
): Promise<string[]> {
  const matches: string[] = [];
  const stack: string[] = [headDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      if (match(entry)) {
        matches.push(normalizeSlashes(relative(headDir, join(dir, entry.name))));
        continue;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
        stack.push(join(dir, entry.name));
      }
    }
  }
  return matches.sort(compareStrings);
}

/**
 * Busca cualquier config ejecutable de ESLint en el árbol del head (sin
 * spawn, sin `node_modules`/`.git`, sin seguir symlinks). Devuelve el path
 * relativo o null. ESLint legacy hace cascade por directorio, así que un
 * `src/.eslintrc.js` también debe bloquear la ejecución. Un symlink con nombre
 * de config ejecutable también bloquea (sin seguirlo).
 */
export async function findExecutableEslintConfig(headDir: string): Promise<string | null> {
  const matches = await walkEslintTree(headDir, (entry) =>
    EXECUTABLE_ESLINT_CONFIG_NAMES.has(entry.name),
  );
  return matches[0] ?? null;
}

/** Devuelve todos los configs de datos de ESLint del árbol (para sanitizar contenido). */
export async function findEslintDataConfigFiles(headDir: string): Promise<string[]> {
  return walkEslintTree(
    headDir,
    (entry) => entry.isFile() && ESLINT_DATA_CONFIG_NAMES.has(entry.name),
  );
}

/** Ordena canónicamente y elimina duplicados exactos (sin locale). */
export function sortAndDedupeDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  const sorted = [...diagnostics].sort(compareDiagnostics);
  const seen = new Set<string>();
  const result: Diagnostic[] = [];
  for (const diagnostic of sorted) {
    const key = diagnosticKey(diagnostic);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(diagnostic);
  }
  return result;
}
