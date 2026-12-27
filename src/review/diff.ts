import {
  ChangedFileStatus,
  type ChangedFile,
  type ChangedLineRanges,
  type DiffHunk,
  type LineRange,
} from '../types/review.types.js';

/** Lenguajes conocidos por extensión (clave = extensión en minúsculas). */
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  vue: 'vue',
  svelte: 'svelte',
  sql: 'sql',
  toml: 'toml',
  ini: 'ini',
};

/** Detecta el lenguaje por el nombre de archivo (extensión), o `null`. */
export function detectLanguage(path: string): string | null {
  const base = path.split('/').pop() ?? path;
  const lower = base.toLowerCase();
  if (lower === 'dockerfile') {
    return 'dockerfile';
  }
  if (lower === 'makefile') {
    return 'makefile';
  }
  const dot = base.lastIndexOf('.');
  if (dot === -1 || dot === base.length - 1) {
    return null;
  }
  return LANGUAGE_BY_EXTENSION[base.slice(dot + 1).toLowerCase()] ?? null;
}

/** Agrupa números de línea consecutivos en rangos contiguos (1-based). */
function groupContiguous(numbers: number[]): LineRange[] {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const ranges: LineRange[] = [];
  for (const n of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && n === last.end + 1) {
      last.end = n;
    } else {
      ranges.push({ start: n, end: n });
    }
  }
  return ranges;
}

/** Fusiona rangos solapados/adyacentes en orden ascendente. */
function mergeRanges(ranges: LineRange[]): LineRange[] {
  if (ranges.length === 0) {
    return [];
  }
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: LineRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end + 1) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push(current);
    }
  }
  return merged;
}

/**
 * Desentrecomilla un path C-quoted por git (`core.quotePath`), p. ej.
 * `"b/a\303\251.txt"` → `b/aé.txt`. Un path sin comillas se devuelve tal cual.
 */
export function unquoteGitPath(raw: string): string {
  const s = raw.trim();
  if (!(s.startsWith('"') && s.endsWith('"')) || s.length < 2) {
    return s;
  }
  const inner = s.slice(1, -1);
  const bytes: number[] = [];
  const simpleEscapes: Record<string, number> = {
    a: 0x07,
    n: 0x0a,
    t: 0x09,
    r: 0x0d,
    b: 0x08,
    f: 0x0c,
    v: 0x0b,
    '"': 0x22,
    '\\': 0x5c,
  };
  for (let i = 0; i < inner.length; i += 1) {
    const c = inner[i];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    i += 1;
    if (i >= inner.length) {
      bytes.push(0x5c);
      break;
    }
    const next = inner[i];
    if (next >= '0' && next <= '7') {
      let octal = next;
      for (let k = 0; k < 2 && i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7'; k += 1) {
        i += 1;
        octal += inner[i];
      }
      bytes.push(Number.parseInt(octal, 8));
    } else {
      bytes.push(simpleEscapes[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Quita comillas git y el prefijo `a/` o `b/` que git antepone a los paths. */
function stripDiffPrefix(path: string): string {
  const unquoted = unquoteGitPath(path);
  if (unquoted.startsWith('a/')) {
    return unquoted.slice(2);
  }
  if (unquoted.startsWith('b/')) {
    return unquoted.slice(2);
  }
  return unquoted;
}

/** Divide `diff --git <old> <new>` respetando paths entrecomillados. */
function parseDiffGitPaths(rest: string): { oldPath: string | null; newPath: string | null } {
  if (rest.startsWith('"')) {
    let end = 1;
    while (end < rest.length) {
      if (rest[end] === '\\') {
        end += 2;
        continue;
      }
      if (rest[end] === '"') {
        break;
      }
      end += 1;
    }
    if (end < rest.length) {
      const first = rest.slice(0, end + 1);
      const remainder = rest.slice(end + 1).trimStart();
      if (remainder) {
        return { oldPath: stripDiffPrefix(first), newPath: stripDiffPrefix(remainder) };
      }
    }
    return { oldPath: null, newPath: null };
  }
  const sepIndex = rest.indexOf(' b/');
  if (sepIndex !== -1) {
    return {
      oldPath: stripDiffPrefix(rest.slice(0, sepIndex)),
      newPath: stripDiffPrefix(rest.slice(sepIndex + 1)),
    };
  }
  const match = /^(\S+) (\S+)$/.exec(rest);
  if (match) {
    return { oldPath: stripDiffPrefix(match[1]), newPath: stripDiffPrefix(match[2]) };
  }
  return { oldPath: null, newPath: null };
}

type ParsedHunk = {
  hunk: DiffHunk;
  additions: number;
  deletions: number;
  nextIndex: number;
};

/** Parsea un hunk (`@@ -old,count +new,count @@`) y sus líneas de cuerpo. */
function parseHunk(lines: string[], start: number): ParsedHunk {
  const header = lines[start];
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
  if (!match) {
    throw new Error(`Malformed hunk header: ${header}`);
  }

  const oldStart = Number.parseInt(match[1], 10);
  const oldLines = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
  const newStart = Number.parseInt(match[3], 10);
  const newLines = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;

  let oldLine = oldStart;
  let newLine = newStart;
  let oldRemaining = oldLines;
  let newRemaining = newLines;
  const newNumbers: number[] = [];
  const oldNumbers: number[] = [];
  let additions = 0;
  let deletions = 0;

  let i = start + 1;
  while (i < lines.length && (oldRemaining > 0 || newRemaining > 0)) {
    const line = lines[i];
    // Cabeceras de otro hunk/archivo sólo pueden aparecer si el hunk venía mal formado.
    if (line.startsWith('diff --git ') || line.startsWith('@@ ')) {
      break;
    }
    if (line.startsWith('\\')) {
      // Marcador "\ No newline at end of file": no es una línea.
      i += 1;
      continue;
    }
    if (line.startsWith('+')) {
      // Incluye contenido que empieza con `++` (raw `+++...`): es una línea agregada.
      newNumbers.push(newLine);
      newLine += 1;
      additions += 1;
      newRemaining -= 1;
    } else if (line.startsWith('-')) {
      // Incluye contenido que empieza con `--` (raw `---...`): es una línea borrada.
      oldNumbers.push(oldLine);
      oldLine += 1;
      deletions += 1;
      oldRemaining -= 1;
    } else if (line.startsWith(' ')) {
      newLine += 1;
      oldLine += 1;
      oldRemaining -= 1;
      newRemaining -= 1;
    } else if (line === '') {
      break;
    } else {
      // Línea de contexto sin prefijo (no debería ocurrir): avanza ambos.
      newLine += 1;
      oldLine += 1;
      oldRemaining -= 1;
      newRemaining -= 1;
    }
    i += 1;
  }

  return {
    hunk: {
      old_start: oldStart,
      old_lines: oldLines,
      new_start: newStart,
      new_lines: newLines,
      changed_line_ranges: {
        new: groupContiguous(newNumbers),
        old: groupContiguous(oldNumbers),
      },
    },
    additions,
    deletions,
    nextIndex: i,
  };
}

/** Parsea el bloque de un archivo (desde `diff --git` hasta el siguiente). */
function parseFileBlock(lines: string[]): ChangedFile {
  let status: ChangedFileStatus = ChangedFileStatus.Modified;
  let oldPath: string | null = null;
  let newPath: string | null = null;
  let binary = false;

  for (const line of lines) {
    if (line.startsWith('@@ ')) {
      break;
    }
    if (line.startsWith('diff --git ')) {
      // Fallback de paths para bloques sin `---`/`+++` (p. ej. binarios).
      const rest = line.slice('diff --git '.length);
      const parsed = parseDiffGitPaths(rest);
      if (parsed.oldPath !== null) {
        oldPath = parsed.oldPath;
      }
      if (parsed.newPath !== null) {
        newPath = parsed.newPath;
      }
    } else if (line.startsWith('new file mode')) {
      status = ChangedFileStatus.Added;
    } else if (line.startsWith('deleted file mode')) {
      status = ChangedFileStatus.Deleted;
    } else if (line.startsWith('rename from ')) {
      oldPath = unquoteGitPath(line.slice('rename from '.length).trim());
      status = ChangedFileStatus.Renamed;
    } else if (line.startsWith('rename to ')) {
      newPath = unquoteGitPath(line.slice('rename to '.length).trim());
      status = ChangedFileStatus.Renamed;
    } else if (line.startsWith('copy from ')) {
      oldPath = unquoteGitPath(line.slice('copy from '.length).trim());
      status = ChangedFileStatus.Copied;
    } else if (line.startsWith('copy to ')) {
      newPath = unquoteGitPath(line.slice('copy to '.length).trim());
      status = ChangedFileStatus.Copied;
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      binary = true;
    } else if (line.startsWith('--- ')) {
      const p = line.slice(4).trim();
      if (p !== '/dev/null') {
        oldPath = stripDiffPrefix(p);
      }
    } else if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      if (p !== '/dev/null') {
        newPath = stripDiffPrefix(p);
      }
    }
  }

  const path = newPath ?? oldPath ?? '';

  const hunks: DiffHunk[] = [];
  let additions = 0;
  let deletions = 0;
  const newRanges: LineRange[] = [];
  const oldRanges: LineRange[] = [];

  let i = 0;
  while (i < lines.length) {
    if (lines[i].startsWith('@@ ')) {
      const parsed = parseHunk(lines, i);
      hunks.push(parsed.hunk);
      additions += parsed.additions;
      deletions += parsed.deletions;
      newRanges.push(...parsed.hunk.changed_line_ranges.new);
      oldRanges.push(...parsed.hunk.changed_line_ranges.old);
      i = parsed.nextIndex;
    } else {
      i += 1;
    }
  }

  const changedLineRanges: ChangedLineRanges = {
    new: mergeRanges(newRanges),
    old: mergeRanges(oldRanges),
  };

  return {
    path,
    status,
    additions,
    deletions,
    language: detectLanguage(path),
    binary,
    hunks: binary ? [] : hunks,
    changed_line_ranges: binary ? { new: [], old: [] } : changedLineRanges,
  };
}

/**
 * Parsea un diff unificado (`git diff --no-color`) a `ChangedFile[]`.
 *
 * Soporta archivos agregados, modificados, borrados, renombrados, copiados y
 * binarios (`Binary files ... differ` / `GIT binary patch`), así como diff
 * vacío (devuelve `[]`) y hunk headers sin longitudes (`@@ -1 +1 @@`).
 */
export function parseUnifiedDiff(diff: string): ChangedFile[] {
  if (!diff) {
    return [];
  }

  const lines = diff.split('\n');
  const blocks: string[][] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current) {
        blocks.push(current);
      }
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) {
    blocks.push(current);
  }

  return blocks.map(parseFileBlock);
}
