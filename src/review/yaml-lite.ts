/* ------------------------------------------------------------------ *
 * `yaml-lite`: léxico y parser YAML mínimo, único para todo el revisor.
 *
 * Subconjunto suficiente para `.tecolote.yaml` y los configs ESLint YAML:
 * mappings/sequences por indentación, flow `[a, b]` / `{k: v}` y JSON
 * como entrada válida. Sin dependencias runtime de YAML.
 *
 * Reglas del léxico (idénticas para todos los callers):
 * - Comentario: `#` fuera de comillas, al inicio de la línea o precedido
 *   de espacio/salto de línea; el resto de la línea se descarta.
 * - Comillas simples: `''` es una comilla literal; no hay escapes.
 * - Comillas dobles: `\n`, `\t` y `\X` → `X` como escape.
 * ------------------------------------------------------------------ */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlValue[] | { [key: string]: YamlValue };

type YamlLine = {
  indent: number;
  text: string;
};

/** Separa por comas en el nivel superior (respeta comillas, escapes y corchetes). */
export function splitTopLevel(text: string, sep = ','): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inSingle) {
      if (c === "'") {
        if (text[i + 1] === "'") {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      if (c === '\\') {
        i += 1;
      } else if (c === '"') {
        inDouble = false;
      }
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === '[' || c === '{') {
      depth += 1;
    } else if (c === ']' || c === '}') {
      depth -= 1;
    } else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Busca el `:` separador de clave/valor (seguido de espacio o fin de línea). */
export function findKeyColon(text: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (c === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (c === ':' && !inSingle && !inDouble) {
      const next = text[i + 1];
      if (next === undefined || next === ' ') {
        return i;
      }
    }
  }
  return -1;
}

/** Decodifica un escalar entrecomillado: `'…'` (con `''` = comilla) o `"…"` (con escapes). */
function decodeQuoted(text: string): string {
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    let out = '';
    for (let i = 1; i < text.length - 1; i++) {
      const c = text[i];
      if (c === '\\' && i + 1 < text.length - 1) {
        const next = text[i + 1];
        if (next === 'n') {
          out += '\n';
        } else if (next === 't') {
          out += '\t';
        } else {
          out += next;
        }
        i += 1;
      } else {
        out += c;
      }
    }
    return out;
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

/** `true` si el escalar viene entrecomillado (comillas simples o dobles). */
export function isQuotedScalar(raw: string): boolean {
  const s = raw.trim();
  return (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  );
}

/** Quita comillas exteriores a un escalar YAML y resuelve sus escapes. */
export function unquoteScalar(raw: string): string {
  const s = raw.trim();
  return isQuotedScalar(s) ? decodeQuoted(s) : s;
}

/** Convierte un escalar YAML en su valor JS (null/bool/número/cadena). */
export function parseScalar(raw: string): YamlScalar {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~' || s === 'Null' || s === 'NULL') {
    return null;
  }
  if (s === 'true' || s === 'True' || s === 'TRUE') {
    return true;
  }
  if (s === 'false' || s === 'False' || s === 'FALSE') {
    return false;
  }
  if (isQuotedScalar(s)) {
    return decodeQuoted(s);
  }
  if (/^-?\d+$/.test(s)) {
    return Number.parseInt(s, 10);
  }
  if (/^-?\d+\.\d+$/.test(s)) {
    return Number.parseFloat(s);
  }
  return s;
}

function parseFlowSeq(inner: string): YamlValue[] {
  const items = splitTopLevel(inner);
  if (items.length === 1 && items[0].trim() === '') {
    return [];
  }
  return items.map((item) => parseScalar(item.trim()));
}

function parseFlowMap(inner: string): { [key: string]: YamlValue } {
  const out: { [key: string]: YamlValue } = {};
  const entries = splitTopLevel(inner);
  for (const entry of entries) {
    const trimmed = entry.trim();
    if (trimmed === '') {
      continue;
    }
    const colon = findKeyColon(trimmed);
    if (colon === -1) {
      throw new Error(`Invalid flow mapping entry: "${trimmed}"`);
    }
    const key = trimmed.slice(0, colon).trim();
    out[key] = parseScalar(trimmed.slice(colon + 1).trim());
  }
  return out;
}

function parseValue(raw: string): YamlValue {
  const s = raw.trim();
  if (/^[|>](?:[+-]?\d*|\d+[+-]?)(?:\s+#.*)?$/.test(s)) {
    throw new Error(
      `Block scalars (${s}) are not supported in .tecolote.yaml v1; use a single-line scalar`,
    );
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    return parseFlowSeq(s.slice(1, -1));
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    return parseFlowMap(s.slice(1, -1));
  }
  return parseScalar(s);
}

function peekIndent(lines: YamlLine[], index: number): number {
  return index < lines.length ? lines[index].indent : -1;
}

function parseBlock(lines: YamlLine[], index: { i: number }, indent: number): YamlValue {
  const first = lines[index.i];
  if (first.text.startsWith('- ')) {
    return parseSequence(lines, index, indent);
  }
  return parseMapping(lines, index, indent);
}

function parseMapping(
  lines: YamlLine[],
  index: { i: number },
  indent: number,
): { [key: string]: YamlValue } {
  const out: { [key: string]: YamlValue } = {};
  while (index.i < lines.length) {
    const line = lines[index.i];
    if (line.indent < indent) {
      break;
    }
    if (line.indent > indent) {
      throw new Error(`Unexpected indentation for "${line.text}"`);
    }
    const text = line.text;
    if (text === '' || text === '---' || text === '...') {
      index.i += 1;
      continue;
    }
    if (text.startsWith('- ')) {
      throw new Error(`Unexpected sequence item where a mapping was expected: "${text}"`);
    }
    const colon = findKeyColon(text);
    if (colon === -1) {
      throw new Error(`Expected "key: value", got "${text}"`);
    }
    const key = text.slice(0, colon).trim();
    if (key === '') {
      throw new Error(`Empty key in line "${text}"`);
    }
    const rest = text.slice(colon + 1).trim();
    if (rest === '') {
      index.i += 1;
      const childIndent = peekIndent(lines, index.i);
      out[key] = childIndent > indent ? parseBlock(lines, index, childIndent) : null;
    } else {
      out[key] = parseValue(rest);
      index.i += 1;
    }
  }
  return out;
}

function parseSequence(lines: YamlLine[], index: { i: number }, indent: number): YamlValue[] {
  const out: YamlValue[] = [];
  while (index.i < lines.length) {
    const line = lines[index.i];
    if (line.indent < indent) {
      break;
    }
    if (line.indent > indent) {
      throw new Error(`Unexpected indentation for "${line.text}"`);
    }
    const text = line.text;
    if (text === '' || text === '---' || text === '...') {
      index.i += 1;
      continue;
    }
    if (!text.startsWith('- ')) {
      break;
    }
    const rest = text.slice(1).trimStart();
    if (rest === '') {
      index.i += 1;
      const childIndent = peekIndent(lines, index.i);
      out.push(childIndent > indent ? parseBlock(lines, index, childIndent) : null);
      continue;
    }
    const colon = findKeyColon(rest);
    if (colon !== -1) {
      // Item `- key: value` que abre un mapping con claves continuadas alineadas.
      const mapping: { [key: string]: YamlValue } = {};
      const firstKey = rest.slice(0, colon).trim();
      const firstRest = rest.slice(colon + 1).trim();
      if (firstRest === '') {
        index.i += 1;
        const childIndent = peekIndent(lines, index.i);
        mapping[firstKey] =
          childIndent > line.indent + 2 ? parseBlock(lines, index, childIndent) : null;
      } else {
        mapping[firstKey] = parseValue(firstRest);
        index.i += 1;
      }
      const contIndent = line.indent + 2;
      while (index.i < lines.length) {
        const next = lines[index.i];
        if (next.indent < contIndent) {
          break;
        }
        if (next.indent > contIndent) {
          throw new Error(`Unexpected indentation for "${next.text}"`);
        }
        const t = next.text;
        if (t === '' || t === '---' || t === '...') {
          index.i += 1;
          continue;
        }
        if (t.startsWith('- ')) {
          break;
        }
        const c2 = findKeyColon(t);
        if (c2 === -1) {
          throw new Error(`Expected "key: value" in mapping item, got "${t}"`);
        }
        const k = t.slice(0, c2).trim();
        const r = t.slice(c2 + 1).trim();
        if (r === '') {
          index.i += 1;
          const childIndent = peekIndent(lines, index.i);
          mapping[k] = childIndent > contIndent ? parseBlock(lines, index, childIndent) : null;
        } else {
          mapping[k] = parseValue(r);
          index.i += 1;
        }
      }
      out.push(mapping);
      continue;
    }
    out.push(parseValue(rest));
    index.i += 1;
  }
  return out;
}

/** Parsea un documento YAML (subconjunto) o JSON, o lanza un error claro. */
export function parseYamlOrJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new Error('Empty policy document');
  }

  // JSON es YAML válido: si empieza como JSON, inténtalo primero.
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // No es JSON válido; cae al parser YAML (soporta flow mappings).
    }
  }

  const rawLines = text.split('\n');
  const lines: YamlLine[] = [];
  for (const raw of rawLines) {
    const withoutComment = stripYamlComments(raw);
    const trimmedLine = withoutComment.trimEnd();
    if (trimmedLine.trim() === '') {
      lines.push({ indent: 0, text: '' });
      continue;
    }
    const match = /^(\s*)(.*)$/.exec(trimmedLine);
    const indentStr = match?.[1] ?? '';
    if (indentStr.includes('\t')) {
      throw new Error('Tabs are not allowed for indentation');
    }
    lines.push({ indent: indentStr.length, text: (match?.[2] ?? '').trim() });
  }

  const index = { i: 0 };
  // Salta el marcador de inicio de documento.
  while (index.i < lines.length && (lines[index.i].text === '' || lines[index.i].text === '---')) {
    index.i += 1;
  }
  if (index.i >= lines.length) {
    throw new Error('Empty policy document');
  }
  const value = parseBlock(lines, index, lines[index.i].indent);
  return value;
}
/** Quita comentarios YAML `# …` fuera de comillas, preservando los saltos de línea. */
export function stripYamlComments(text: string): string {
  const out: string[] = [];
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inSingle) {
      out.push(c);
      if (c === "'") {
        if (text[i + 1] === "'") {
          out.push(text[i + 1]);
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      out.push(c);
      if (c === '\\' && i + 1 < text.length) {
        out.push(text[i + 1]);
        i += 1;
      } else if (c === '"') {
        inDouble = false;
      }
      continue;
    }
    if (c === "'") {
      inSingle = true;
      out.push(c);
      continue;
    }
    if (c === '"') {
      inDouble = true;
      out.push(c);
      continue;
    }
    if (c === '#' && (i === 0 || /[\s\n]/.test(text[i - 1]))) {
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      if (i < text.length) {
        out.push('\n');
      }
      continue;
    }
    out.push(c);
  }
  return out.join('');
}

/** Índice del cierre de una cadena entrecomillada que empieza en `start` (o fin del texto). */
export function skipQuotedText(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (quote === "'" && c === "'") {
      if (text[i + 1] === "'") {
        i += 1;
        continue;
      }
      return i;
    }
    if (quote === '"') {
      if (c === '\\') {
        i += 1;
        continue;
      }
      if (c === '"') {
        return i;
      }
    }
  }
  return text.length - 1;
}

/** Índice del cierre que balancea el delimitador abierto en `start` (-1 si no cierra). */
export function findBalancedEnd(
  text: string,
  start: number,
  open: '[' | '{',
  close: ']' | '}',
): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inSingle) {
      if (c === "'") {
        if (text[i + 1] === "'") {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      if (c === '\\') {
        i += 1;
      } else if (c === '"') {
        inDouble = false;
      }
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === open) {
      depth += 1;
    } else if (c === close) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/** Indentación (espacios o tabs) de la línea que contiene `index` en `text`. */
export function yamlLineIndent(text: string, index: number): number {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  let indent = 0;
  while (
    lineStart + indent < index &&
    (text[lineStart + indent] === ' ' || text[lineStart + indent] === '\t')
  ) {
    indent += 1;
  }
  return indent;
}
