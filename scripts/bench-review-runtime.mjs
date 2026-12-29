#!/usr/bin/env node
/**
 * Benchmark reproducible de runtime de review (F6 3.1, D6).
 *
 * Mide, con los módulos compilados de `dist/review/*.js` (sin dependencias):
 *   1. Clones efectivos por corrida: hoy (contexto compartido) = 1 vs antes = 2.
 *   2. Latencia `get_review_pack` frío vs caliente (ms por corrida + mediana).
 *   3. Latencia `validate_review` (llamada medida del escenario y mediana de repeticiones; es pura, sin caché).
 *   4. Concurrencia N (heads distintos y mismo head): wall, clones y RSS.
 *   5. Tienda durable: tamaño del archivo (bytes) y costo medio por mutación.
 *   6. Resumen en tabla Markdown.
 *
 * El informe se escribe fuera del checkout (por defecto bajo
 * `~/.cache/tecolote/bench/`); si la ruta resuelta cae dentro del repo se
 * aborta con exit 2. No imprime tokens ni rutas personales.
 *
 * F6 3.2: el informe normal incluye `## Lectura para 3.2` (y `decision32` en
 * JSON), derivada de los datos medidos. Umbral documentado: sin degradación si
 * 0 errores, clones esperados (N) con heads distintos, singleflight 1 clone y
 * RSS pico de heads distintos por debajo de 400 MB (DECISION32_RSS_THRESHOLD_MB);
 * en ese caso no se adoptan controles (semáforo/cola/mirror-LRU).
 *
 * F6 3.3: modo corpus (`--corpus` + `--corpus-source`) mide builds sobre PRs
 * del corpus offline (ms, clones con shim de git, RSS pico y hash de pack) y
 * modo comparación (`--versions label=path` repetible) orquesta un subproceso
 * por versión y reporta paridad de hashes por caso. Los clones se cuentan con
 * un shim de `git` (invocaciones `git clone`), independiente de la API de cada
 * build; `clones` en el JSON es el máximo por corrida entre repeticiones.
 *
 * Uso:
 *   node scripts/bench-review-runtime.mjs [--app-dir <path>] [--source <path>]
 *       [--repo <owner/name>] [--base <sha>] [--head <sha>]
 *       [--concurrency <N>] [--runs <R>] [--out <md>] [--json <path>] [--help]
 *   node scripts/bench-review-runtime.mjs --app-dir <path> --corpus <path>
 *       --corpus-source <path> [--cases <n>] [--runs <R>] [--out <md>]
 *       [--json <path>]
 *   node scripts/bench-review-runtime.mjs --corpus <path> --corpus-source <path>
 *       [--cases <n>] [--runs <R>] --versions <label>=<path> [...] [--out <md>]
 *       [--json <path>]
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { cpus, homedir, platform, release, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DECISION32_RSS_THRESHOLD_MB = 400;

const CI_UNAVAILABLE = {
  state: 'unavailable',
  total_count: 0,
  statuses: [],
  error: 'benchmark offline: CI not available',
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function loadDist(appDir, rel) {
  return import(pathToFileURL(resolve(appDir, 'dist', rel)).href);
}

/** Metadatos de la build en `appDir`: package.json + commit corto de git. */
async function buildInfo(appDir, label) {
  const pkgPath = resolve(appDir, 'package.json');
  let pkg;
  try {
    pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  } catch {
    pkg = {};
  }
  let commit = 'sin commit';
  try {
    const { stdout } = await execFileAsync('git', ['-C', appDir, 'rev-parse', '--short', 'HEAD'], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const short = stdout.trim();
    if (short) {
      commit = short;
    }
  } catch {
    // no es un checkout git: se conserva "sin commit"
  }
  return {
    ...(label !== undefined ? { label } : {}),
    name: typeof pkg.name === 'string' ? pkg.name : 'unknown',
    version: typeof pkg.version === 'string' ? pkg.version : 'unknown',
    commit,
    appDir,
  };
}

function fmtBuild(build) {
  return `${build.name}@${build.version} (commit ${build.commit})`;
}

/** Valida que `appDir` tenga package.json y dist/review/pack.js; si no, exit 2. */
function assertAppDir(appDir) {
  if (!existsSync(resolve(appDir, 'package.json'))) {
    fail(`uso: --app-dir no tiene package.json (${appDir})`, 2);
  }
  if (!existsSync(resolve(appDir, 'dist', 'review', 'pack.js'))) {
    fail(`uso: --app-dir no tiene dist/review/pack.js (${appDir})`, 2);
  }
}

/** Duración de `fn` en ms (process.hrtime) junto con su resultado. */
async function timed(fn) {
  const start = process.hrtime.bigint();
  const value = await fn();
  const end = process.hrtime.bigint();
  return { value, ms: Number(end - start) / 1e6 };
}

function median(values) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function fmtMs(ms) {
  return `${ms.toFixed(2)} ms`;
}

function mb(bytes) {
  return bytes / (1024 * 1024);
}

function fmtMb(bytes) {
  return `${mb(bytes).toFixed(1)} MB`;
}

/**
 * Lectura para 3.2 derivada de los datos: sin degradación medida sólo si no hay
 * errores, los N heads distintos hacen exactamente N clones, el mismo head hace
 * 1 clone (singleflight) y el RSS pico de heads distintos queda por debajo del
 * umbral documentado (DECISION32_RSS_THRESHOLD_MB = 400 MB).
 */
function computeDecision32(data, concurrency) {
  const failures = [];
  if (!Array.isArray(data.errors) || data.errors.length !== 0) {
    failures.push(`errores de escenarios: ${(data.errors ?? []).length}`);
  }
  if (data.concurrency == null) {
    failures.push('sin datos de concurrencia');
  } else {
    const { distinct, same } = data.concurrency;
    if (distinct.errors !== 0) {
      failures.push(`errores con heads distintos: ${distinct.errors}`);
    }
    if (distinct.clones !== concurrency) {
      failures.push(`clones heads distintos: ${distinct.clones} (esperado ${concurrency})`);
    }
    if (same.clones !== 1) {
      failures.push(`clones mismo head: ${same.clones} (esperado 1, singleflight)`);
    }
    if (distinct.rss.peak >= DECISION32_RSS_THRESHOLD_MB * 1024 * 1024) {
      failures.push(
        `RSS pico: ${fmtMb(distinct.rss.peak)} (umbral ${DECISION32_RSS_THRESHOLD_MB} MB)`,
      );
    }
  }
  if (failures.length === 0) {
    const peakMb = fmtMb(data.concurrency.distinct.rss.peak);
    return {
      adopt: false,
      reason:
        `Sin degradación medida con N=${concurrency}: clones esperados (${concurrency}), ` +
        `0 errores, singleflight 1 clone, RSS pico ${peakMb} ⇒ no se adoptan controles ` +
        '(semáforo/cola/mirror-LRU)',
    };
  }
  return {
    adopt: true,
    reason:
      `Se observa degradación/fallo con N=${concurrency} (${failures.join('; ')}): ` +
      'evaluar controles',
  };
}

/** Corre `git -C <source> ...` sin shell ni configuración global del usuario. */
async function git(source, args) {
  const { stdout } = await execFileAsync('git', ['-C', source, ...args], {
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** Resuelve un ref a SHA-40 en `source`; devuelve `null` si no existe. */
async function resolveSha(source, ref) {
  try {
    return (await git(source, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  } catch {
    return null;
  }
}

/** `git rev-list --max-count=N <head>` en `source`. */
async function revList(source, maxCount, head) {
  const out = await git(source, ['rev-list', `--max-count=${maxCount}`, head]);
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** SHA del padre de `sha` en `source`, o `null` si no tiene (root commit). */
async function parentOf(source, sha) {
  try {
    return (await git(source, ['rev-parse', '--verify', `${sha}^`])).trim();
  } catch {
    return null;
  }
}

/** ¿Está `candidate` dentro del directorio `dir`? (comparación por rutas absolutas). */
function isInside(candidate, dir) {
  const rel = relative(resolve(dir), resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Contador mutable de clones; cada contexto instrumentado lo incrementa. */
function makeCounter() {
  return { n: 0 };
}

/** `ReviewContext` que cuenta clones reales de `withWorktree`. */
function instrumentedContext(ReviewContext, withWorktree, counter) {
  return new ReviewContext({
    withWorktree: async (opts, fn) => {
      counter.n += 1;
      return withWorktree(opts, fn);
    },
  });
}

/** Muestrea `process.memoryUsage().rss` cada 50 ms mientras corre `fn`. */
async function withRssSampling(fn) {
  const before = process.memoryUsage().rss;
  let peak = before;
  const interval = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peak) {
      peak = rss;
    }
  }, 50);
  if (typeof interval.unref === 'function') {
    interval.unref();
  }
  try {
    const result = await fn();
    return { before, peak, after: process.memoryUsage().rss, ...result };
  } finally {
    clearInterval(interval);
  }
}

// ---------------------------------------------------------------------------
// Argumentos
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (!token.startsWith('--')) {
      continue;
    }
    const eq = token.indexOf('=');
    if (eq !== -1) {
      const key = token.slice(2, eq);
      const value = token.slice(eq + 1);
      if (key === 'versions') {
        if (!Array.isArray(args.versions)) {
          args.versions = [];
        }
        args.versions.push(value);
      } else {
        args[key] = value;
      }
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      if (key === 'versions') {
        if (!Array.isArray(args.versions)) {
          args.versions = [];
        }
        args.versions.push(next);
      } else {
        args[key] = next;
      }
      i += 1;
    }
  }
  return args;
}

const USAGE = `Uso: node scripts/bench-review-runtime.mjs [opciones]

Benchmark reproducible de runtime de review (F6 3.1, 3.2, 3.3). Sin dependencias
externas; importa los módulos compilados de <app-dir>/dist/review/*.js.

Opciones (escenarios 1-5, sin --corpus):
  --source <path>       Repo git fuente para clonar (default: raíz del repo del script).
  --repo <owner/name>   Slug que va al pack (default: example/tecolote).
  --base <sha>          SHA base (default: HEAD~1 del --source).
  --head <sha>          SHA head (default: HEAD del --source).
  --concurrency <N>     N de corridas concurrentes, 1-16 (default: 4).
  --runs <R>            Repeticiones de latencias (default: 2).
  --out <path>          Informe Markdown (default: ~/.cache/tecolote/bench/bench-review-runtime-<UTC>.md).
  --json <path>         Opcional: mismo contenido en JSON.

Opciones comunes:
  --app-dir <path>      Build a medir (default: raíz del repo del script); debe tener
                        package.json y dist/review/pack.js.
  --help                Imprime este uso y sale 0.

Modo corpus (un build):
  --corpus <path>       Corpus JSON offline del portfolio (fuera de checkouts git).
  --corpus-source <path>  Clon local con los commits base/head del corpus (requerido).
  --cases <n>           Primeros n PRs (por número) con base/head distintos y presentes en
                        --corpus-source (default: 3).
  --out <path>          Informe Markdown (default: ~/.cache/tecolote/bench/bench-corpus-<UTC>.md).

Modo comparación de versiones (requiere --corpus y --corpus-source):
  --versions <label>=<path>  Repetible; lanza un subproceso por versión.
  --out <path>          Informe Markdown (default: ~/.cache/tecolote/bench/bench-versions-<UTC>.md).`;

function fail(message, code = 1) {
  console.error(`error: ${message}`);
  process.exit(code);
}

// ---------------------------------------------------------------------------
// Reporte (Markdown + JSON)
// ---------------------------------------------------------------------------

function timestampUtc() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
}

function renderMarkdown(data) {
  const h = data.header;
  const lines = [];
  lines.push('# Benchmark de runtime de review — F6 3.1');
  lines.push('');
  lines.push('## Cabecera');
  lines.push('');
  lines.push(`- **Fecha (UTC):** ${h.date}`);
  lines.push(`- **Node:** ${h.node}`);
  lines.push(`- **Plataforma:** ${h.platform}`);
  lines.push(`- **CPUs:** ${h.cpus} (${h.cpuModel})`);
  if (h.build) {
    lines.push(`- **Build:** ${fmtBuild(h.build)}`);
  }
  lines.push(`- **Source:** \`${h.source}\``);
  lines.push(`- **Base:** \`${h.base}\``);
  lines.push(`- **Head:** \`${h.head}\``);
  lines.push(`- **Concurrencia:** ${h.concurrency}`);
  lines.push(`- **Runs:** ${h.runs}`);
  lines.push('');

  lines.push('## 1. Clones efectivos por corrida (1 vs 2)');
  lines.push('');
  if (data.clones == null) {
    lines.push('- no disponible (ver errores)');
  } else {
    const s1 = data.clones;
    lines.push(`- **Hoy (contexto compartido, F5):** \`${s1.shared}\` clone(s)`);
    lines.push(`- **Antes (sin contexto compartido):** \`${s1.separate}\` clone(s)`);
    lines.push(`- **Aserto:** \`shared === 1\` (${s1.shared === 1 ? 'ok' : 'FALLA'}), \`separate === 2\` (${s1.separate === 2 ? 'ok' : 'FALLA'})`);
  }
  lines.push('');

  lines.push('## 2. Latencia `get_review_pack` frío vs caliente');
  lines.push('');
  if (data.pack == null) {
    lines.push('- no disponible (ver errores)');
    lines.push('');
  } else {
    lines.push('### Frío (incluye clone + checkout + armado del pack)');
    lines.push('');
    data.pack.cold.runs.forEach((ms, i) => lines.push(`- corrida ${i + 1}: ${fmtMs(ms)}`));
    lines.push(`- **mediana:** ${fmtMs(data.pack.cold.median)}`);
    lines.push('');
    lines.push('### Caliente (worktree ya clonado, sin clone)');
    lines.push('');
    data.pack.warm.runs.forEach((ms, i) => lines.push(`- corrida ${i + 1}: ${fmtMs(ms)}`));
    lines.push(`- **mediana:** ${fmtMs(data.pack.warm.median)}`);
    lines.push('');
  }

  lines.push('## 3. Latencia `validate_review`');
  lines.push('');
  if (data.validate == null) {
    lines.push('- no disponible (ver errores)');
    lines.push('');
  } else {
    lines.push(`- **Llamada medida del escenario de validación (escenario 3; ya hubo 2 llamadas previas en el escenario 1 y validateReview es pura, sin caché):** ${fmtMs(data.validate.cold)}`);
    lines.push('');
    data.validate.warm.runs.forEach((ms, i) =>
      lines.push(`- llamada siguiente ${i + 1}: ${fmtMs(ms)}`),
    );
    lines.push(
      `- **mediana de las ${data.validate.warm.runs.length} llamadas siguientes (sin caché: validateReview es pura):** ${fmtMs(data.validate.warm.median)}`,
    );
    lines.push(`- **valid:** ${data.validate.valid}`);
    lines.push('');
  }

  lines.push(`## 4. Concurrencia N=${h.concurrency} sobre el repo representativo`);
  lines.push('');
  if (data.concurrency == null) {
    lines.push('- no disponible (ver errores)');
    lines.push('');
  } else {
    lines.push('### Heads distintos');
    lines.push('');
    lines.push(`- **wall time:** ${fmtMs(data.concurrency.distinct.wall)}`);
    lines.push(`- **clones efectivos (esperado ${h.concurrency}):** \`${data.concurrency.distinct.clones}\``);
    lines.push(`- **errores por corrida:** ${data.concurrency.distinct.errors}`);
    lines.push(`- **RSS antes:** ${fmtMb(data.concurrency.distinct.rss.before)}`);
    lines.push(`- **RSS pico:** ${fmtMb(data.concurrency.distinct.rss.peak)}`);
    lines.push(`- **RSS después:** ${fmtMb(data.concurrency.distinct.rss.after)}`);
    lines.push('');
    lines.push('### Mismo head/base (mismo key)');
    lines.push('');
    lines.push(`- **wall time:** ${fmtMs(data.concurrency.same.wall)}`);
    lines.push(`- **clones efectivos (esperado 1, singleflight):** \`${data.concurrency.same.clones}\``);
    lines.push(`- **errores por corrida:** ${data.concurrency.same.errors}`);
    lines.push('');
  }

  lines.push('## 5. Tienda durable');
  lines.push('');
  if (data.store == null) {
    lines.push('- no disponible (ver errores)');
  } else {
    lines.push('| K | tamaño archivo (bytes) | costo medio por mutación (ms) |');
    lines.push('| --- | ---: | ---: |');
    for (const row of data.store) {
      lines.push(`| ${row.k} | ${row.bytes} | ${row.msPerMutation.toFixed(4)} |`);
    }
  }
  lines.push('');

  lines.push('## 6. Resumen');
  lines.push('');
  lines.push('| métrica | valor |');
  lines.push('| --- | --- |');
  lines.push(`| clones hoy (contexto compartido) | ${data.clones ? data.clones.shared : 'n/d'} |`);
  lines.push(`| clones antes (sin contexto) | ${data.clones ? data.clones.separate : 'n/d'} |`);
  lines.push(`| pack frío mediana | ${data.pack ? fmtMs(data.pack.cold.median) : 'n/d'} |`);
  lines.push(`| pack caliente mediana | ${data.pack ? fmtMs(data.pack.warm.median) : 'n/d'} |`);
  lines.push(`| validate llamada medida (escenario 3) | ${data.validate ? fmtMs(data.validate.cold) : 'n/d'} |`);
  lines.push(`| validate mediana siguientes | ${data.validate ? fmtMs(data.validate.warm.median) : 'n/d'} |`);
  lines.push(`| concurrencia N=${h.concurrency} wall | ${data.concurrency ? fmtMs(data.concurrency.distinct.wall) : 'n/d'} |`);
  lines.push(`| concurrencia N=${h.concurrency} clones | ${data.concurrency ? data.concurrency.distinct.clones : 'n/d'} |`);
  lines.push(`| concurrencia N=${h.concurrency} RSS pico | ${data.concurrency ? fmtMb(data.concurrency.distinct.rss.peak) : 'n/d'} |`);
  const storeSummary = (k) => {
    if (data.store == null) {
      return 'n/d';
    }
    const row = data.store.find((r) => r.k === k);
    return row ? `${row.bytes}` : '-';
  };
  lines.push(`| tienda durable bytes K=1 | ${storeSummary(1)} |`);
  lines.push(`| tienda durable bytes K=100 | ${storeSummary(100)} |`);
  lines.push(`| tienda durable bytes K=1000 | ${storeSummary(1000)} |`);
  lines.push('');

  lines.push('## Lectura para 3.2');
  lines.push('');
  if (data.decision32) {
    lines.push(`- **adoptar controles:** ${data.decision32.adopt ? 'sí' : 'no'}`);
    lines.push(`- **lectura:** ${data.decision32.reason}`);
  } else {
    lines.push('- no disponible (ver errores)');
  }
  lines.push('');

  if (Array.isArray(data.errors) && data.errors.length > 0) {
    lines.push('## Errores');
    lines.push('');
    for (const entry of data.errors) {
      lines.push(`- \`${entry.scenario}\`: ${entry.error}`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Escenarios
// ---------------------------------------------------------------------------

/** Construye un Review v1 válido contra `pack`, reconociendo la salud del pack. */
function buildValidReviewV1(pack, headSha, computePackHealth) {
  const health = computePackHealth(pack);
  const findings = health.facts.map((fact, i) => {
    const blocking = fact.level === 'blocking';
    return {
      id: `ACK-${i + 1}`,
      severity: blocking ? 'blocker' : 'nit',
      category: 'policy',
      origin: fact.required_origin,
      path: 'README.md',
      start_line: 1,
      summary: `acknowledge pack health fact ${fact.id}`,
      evidence: [],
      ...(blocking ? { rule_id: `bench-ack-${fact.id}` } : {}),
    };
  });
  return {
    schema_version: '1',
    head_sha: headSha,
    pack_hash: pack.pack_hash,
    findings,
    verdict: { value: 'looks_good', event: 'comment' },
  };
}

/** Valida una sola vez el review y lanza si no es válido (con los errores). */
async function assertValidReview(validateReview, review, options) {
  const report = await validateReview(review, options);
  if (report.valid !== true) {
    const errors = (report.errors ?? []).map((e) => `${e.field}: ${e.message}`).join(' | ');
    throw new Error(`Review v1 construido no es válido: ${errors || 'sin detalles'}`);
  }
  return report;
}

// ---------------------------------------------------------------------------
// Modo corpus y comparación de versiones (F6 3.3)
// ---------------------------------------------------------------------------

function failUsage(message) {
  fail(message, 2);
}

/** Resuelve la ruta real de `git` en el PATH actual (antes de prepender el shim). */
async function resolveGitBinary() {
  let stdout = '';
  try {
    ({ stdout } = await execFileAsync('/bin/sh', ['-c', 'command -v git'], {
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }));
  } catch {
    // sin git en PATH: cae al error explícito de abajo
  }
  const resolved = String(stdout).trim();
  if (!resolved) {
    failUsage('uso: no se encontró `git` en PATH (el shim de clones lo necesita)');
  }
  return resolved;
}

/** Instala un shim de `git` en un dir temporal que registra argv y delega al git real. */
async function installGitShim() {
  const gitBinary = await resolveGitBinary();
  const quotedBin = gitBinary.replace(/'/g, `'\\''`);
  const dir = await mkdtemp(join(tmpdir(), 'tecolote-bench-git-'));
  const logPath = join(dir, 'git-args.log');
  await writeFile(logPath, '', 'utf8');
  const quotedLog = logPath.replace(/'/g, `'\\''`);
  await writeFile(
    join(dir, 'git'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${quotedLog}'\nexec '${quotedBin}' "$@"\n`,
    { mode: 0o755, encoding: 'utf8' },
  );
  return { dir, logPath, gitBinary };
}

/** Cuenta invocaciones `git clone` registradas por el shim. */
async function countClones(logPath) {
  const text = await readFile(logPath, 'utf8');
  return text
    .split('\n')
    .filter((line) => line === 'clone' || line.startsWith('clone ')).length;
}

/** Resuelve y valida `--corpus`, `--corpus-source`, `--cases` y los SHAs muestreados. */
async function resolveCorpusInputs(args, appDir, extraCheckouts = []) {
  if (typeof args.corpus !== 'string') {
    failUsage('uso: --corpus requiere una ruta (string)');
  }
  if (typeof args['corpus-source'] !== 'string') {
    failUsage('uso: --corpus requiere --corpus-source <path>');
  }
  if (args.cases !== undefined && typeof args.cases !== 'string') {
    failUsage('uso: --cases requiere un número');
  }
  const cases = args.cases === undefined ? 3 : Number(args.cases);
  if (!Number.isInteger(cases) || cases < 1) {
    failUsage(`uso: --cases debe ser un entero >= 1, recibido "${args.cases}"`);
  }
  const runs = args.runs === undefined ? 2 : Number(args.runs);
  if (!Number.isInteger(runs) || runs < 1) {
    failUsage(`--runs debe ser un entero >= 1, recibido "${args.runs}"`);
  }

  const corpusPath = resolve(args.corpus);
  const corpusSource = resolve(args['corpus-source']);
  const checkouts = [ROOT, appDir, corpusSource, ...extraCheckouts];
  if (checkouts.some((dir) => isInside(corpusPath, dir))) {
    failUsage('uso: --corpus cae dentro de un checkout git; usa una ruta fuera del repo');
  }
  if (!existsSync(corpusPath)) {
    failUsage(`uso: --corpus no existe (${corpusPath})`);
  }
  if (!existsSync(corpusSource)) {
    failUsage(`uso: --corpus-source no existe (${corpusSource})`);
  }
  let corpus;
  try {
    corpus = JSON.parse(await readFile(corpusPath, 'utf8'));
  } catch {
    failUsage('uso: --corpus no es un JSON válido');
  }
  if (!corpus || !Array.isArray(corpus.prs)) {
    failUsage('uso: --corpus debe ser un objeto JSON con "prs" arreglo');
  }
  if (typeof corpus.repo !== 'string' || !corpus.repo.includes('/')) {
    failUsage('uso: --corpus.repo debe tener forma "owner/repo"');
  }
  const slash = corpus.repo.indexOf('/');
  const owner = corpus.repo.slice(0, slash);
  const repoName = corpus.repo.slice(slash + 1);

  try {
    await git(corpusSource, ['rev-parse', '--git-dir']);
  } catch {
    failUsage(`uso: --corpus-source no es un repo git (${corpusSource})`);
  }
  const eligible = corpus.prs
    .filter((pr) => pr && pr.base_sha && pr.head_sha && pr.base_sha !== pr.head_sha)
    .sort((a, b) => Number(a.number) - Number(b.number));
  const samples = [];
  for (const pr of eligible) {
    if (samples.length >= cases) {
      break;
    }
    // Cada SHA muestreado debe existir como commit en --corpus-source.
    let present = true;
    for (const sha of [pr.base_sha, pr.head_sha]) {
      try {
        await git(corpusSource, ['cat-file', '-e', `${sha}^{commit}`]);
      } catch {
        present = false;
        break;
      }
    }
    if (present) {
      samples.push({ number: pr.number, baseSha: pr.base_sha, headSha: pr.head_sha });
    }
  }
  if (samples.length < cases) {
    failUsage(
      `uso: --cases ${cases}: solo ${samples.length} PRs con base/head presentes en --corpus-source`,
    );
  }

  return {
    corpusPath,
    corpusSource,
    corpusRepo: corpus.repo,
    owner,
    repoName,
    samples,
    cases,
    runs,
  };
}

function resolveReportPaths(args, defaultBaseName, checkouts) {
  if (args.out !== undefined && typeof args.out !== 'string') {
    failUsage('uso: --out requiere una ruta (string)');
  }
  if (args.json !== undefined && typeof args.json !== 'string') {
    failUsage('uso: --json requiere una ruta (string)');
  }
  const defaultOut = join(homedir(), '.cache', 'tecolote', 'bench', defaultBaseName);
  const out = resolve(args.out ?? defaultOut);
  if (checkouts.some((dir) => isInside(out, dir))) {
    failUsage(
      `la ruta del informe cae dentro de un checkout git (${out}); usa una ruta fuera del repo`,
    );
  }
  const jsonPath = args.json !== undefined ? resolve(args.json) : null;
  if (jsonPath !== null && checkouts.some((dir) => isInside(jsonPath, dir))) {
    failUsage(`la ruta del JSON cae dentro de un checkout git (${jsonPath})`);
  }
  return { out, jsonPath };
}

/** Carga el constructor de packs según la API de la build (0.3.x con context vs v0.2.0). */
async function loadCorpusBuild(appDir) {
  const packMod = await loadDist(appDir, 'review/pack.js');
  const hasContext = existsSync(resolve(appDir, 'dist', 'review', 'context.js'));
  if (hasContext) {
    const { ReviewContext, withReviewLease } = await loadDist(appDir, 'review/context.js');
    return {
      computePackHashFor: packMod.computePackHashFor,
      async build({ source, repo, owner, repoName, prNumber, baseSha, headSha }) {
        const ctx = new ReviewContext({});
        return withReviewLease(
          ctx,
          {
            owner,
            repo: repoName,
            headSha,
            worktree: { source, baseSha, headSha, prNumber },
          },
          async (c) =>
            packMod.buildReviewPackFromWorktree({
              headDir: c.path,
              mergeBase: c.mergeBase,
              repo,
              prNumber,
              baseSha,
              headSha,
              ci: CI_UNAVAILABLE,
              runChecks: false,
            }),
        );
      },
    };
  }
  return {
    computePackHashFor: packMod.computePackHashFor,
    async build({ source, repo, prNumber, baseSha, headSha }) {
      return packMod.buildReviewPack({
        source,
        repo,
        prNumber,
        baseSha,
        headSha,
        ci: CI_UNAVAILABLE,
        runChecks: false,
      });
    },
  };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Corre los casos muestreados sobre un único build, con shim de git para clones. */
async function measureCorpusCases({ appDir, inputs, build, extraHeader = {} }) {
  const { corpusSource, corpusRepo, owner, repoName, samples, runs, cases } = inputs;
  const loaded = await loadCorpusBuild(appDir);
  const buildLabel = build.label ?? `${build.name}@${build.version}`;
  const shim = await installGitShim();
  const originalPath = process.env.PATH ?? '';
  const data = {
    header: {
      date: new Date().toISOString(),
      node: process.version,
      platform: `${platform()} ${process.arch} (${release()})`,
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model ?? 'unknown',
      ...extraHeader,
      corpus: inputs.corpusPath,
      corpusRepo,
      corpusSource,
      cases,
      runs,
      build,
    },
    build,
    cases: [],
    errors: [],
  };

  process.env.PATH = `${shim.dir}:${originalPath}`;
  try {
    for (const sample of samples) {
      try {
        const measured = await withRssSampling(async () => {
          const msRuns = [];
          const clonesPerRun = [];
          let packHash = null;
          let packHashField = null;
          for (let i = 0; i < runs; i += 1) {
            const beforeClones = await countClones(shim.logPath);
            const { value: pack, ms } = await timed(() =>
              loaded.build({
                source: corpusSource,
                repo: corpusRepo,
                owner,
                repoName,
                prNumber: sample.number,
                baseSha: sample.baseSha,
                headSha: sample.headSha,
              }),
            );
            const afterClones = await countClones(shim.logPath);
            clonesPerRun.push(afterClones - beforeClones);
            msRuns.push(ms);
            if (packHash === null) {
              packHash = loaded.computePackHashFor(pack);
              packHashField =
                pack && typeof pack.pack_hash === 'string' ? pack.pack_hash : null;
            }
          }
          return {
            ms: { runs: msRuns, median: median(msRuns) },
            clones: Math.max(...clonesPerRun),
            packHash,
            packHashField,
          };
        });
        data.cases.push({
          pr: sample.number,
          baseSha: sample.baseSha,
          headSha: sample.headSha,
          ms: measured.ms,
          clones: measured.clones,
          rss: { before: measured.before, peak: measured.peak, after: measured.after },
          packHash: measured.packHash,
          packHashField: measured.packHashField,
        });
      } catch (error) {
        const message = errorMessage(error);
        data.errors.push({ version: buildLabel, pr: sample.number, error: message });
        data.cases.push({
          pr: sample.number,
          baseSha: sample.baseSha,
          headSha: sample.headSha,
          ms: null,
          clones: null,
          rss: null,
          packHash: null,
          packHashField: null,
          error: message,
        });
      }
    }
  } finally {
    process.env.PATH = originalPath;
    await rm(shim.dir, { recursive: true, force: true });
  }
  return data;
}

function shortSha(sha) {
  return typeof sha === 'string' ? sha.slice(0, 7) : 'n/d';
}

function shortHash(hash) {
  return typeof hash === 'string' ? hash.slice(0, 12) : 'n/d';
}

function renderCorpusMarkdown(data) {
  const h = data.header;
  const lines = [];
  lines.push('# Benchmark de review sobre corpus — F6 3.3');
  lines.push('');
  lines.push('## Cabecera');
  lines.push('');
  lines.push(`- **Fecha (UTC):** ${h.date}`);
  lines.push(`- **Node:** ${h.node}`);
  lines.push(`- **Plataforma:** ${h.platform}`);
  lines.push(`- **CPUs:** ${h.cpus} (${h.cpuModel})`);
  lines.push(`- **Corpus:** \`${h.corpus}\``);
  lines.push(`- **Corpus repo:** \`${h.corpusRepo}\``);
  lines.push(`- **Corpus source:** \`${h.corpusSource}\``);
  lines.push(`- **Casos:** ${h.cases}`);
  lines.push(`- **Runs:** ${h.runs}`);
  lines.push(`- **Build:** ${fmtBuild(data.build)}`);
  lines.push(`- **App dir:** \`${data.build.appDir}\``);
  lines.push('');
  lines.push('## Casos');
  lines.push('');
  lines.push('| PR | base | head | ms (mediana) | clones | RSS pico | hash |');
  lines.push('| ---: | --- | --- | ---: | ---: | ---: | --- |');
  for (const c of data.cases ?? []) {
    if (c.ms == null) {
      lines.push(
        `| ${c.pr} | ${shortSha(c.baseSha)} | ${shortSha(c.headSha)} | no disponible (ver errores) | - | - | - |`,
      );
    } else {
      lines.push(
        `| ${c.pr} | ${shortSha(c.baseSha)} | ${shortSha(c.headSha)} | ${fmtMs(c.ms.median)} | ${c.clones} | ${fmtMb(c.rss.peak)} | \`${shortHash(c.packHash)}\` |`,
      );
    }
  }
  lines.push('');
  lines.push('- clones: medidos con shim de git (invocaciones `git clone`)');
  lines.push('');
  if (Array.isArray(data.errors) && data.errors.length > 0) {
    lines.push('## Errores');
    lines.push('');
    for (const entry of data.errors) {
      lines.push(`- ${entry.version} PR #${entry.pr ?? 'n/d'}: ${entry.error}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

async function runSingleCorpusMode(args, appDir) {
  const inputs = await resolveCorpusInputs(args, appDir);
  const { out, jsonPath } = resolveReportPaths(
    args,
    `bench-corpus-${timestampUtc()}.md`,
    [ROOT, appDir, inputs.corpusSource],
  );
  const build = await buildInfo(appDir);
  build.label = `${build.name}@${build.version}`;
  const data = await measureCorpusCases({ appDir, inputs, build });

  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, renderCorpusMarkdown(data), 'utf8');
  if (jsonPath !== null) {
    await mkdir(dirname(jsonPath), { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  }
  console.log(`Informe: ${out}`);
  console.log(
    JSON.stringify({
      build: data.build,
      cases: data.cases,
      errors: data.errors,
    }),
  );
  return data.errors.length > 0 ? 1 : 0;
}

function parseVersionsArg(value) {
  if (!Array.isArray(value)) {
    failUsage('uso: --versions requiere <label>=<path> (repetible)');
  }
  const versions = [];
  for (const item of value) {
    const eq = item.indexOf('=');
    if (eq <= 0 || eq === item.length - 1) {
      failUsage(`uso: --versions debe ser <label>=<path>, recibido "${item}"`);
    }
    const label = item.slice(0, eq);
    if (versions.some((v) => v.label === label)) {
      failUsage(`uso: --versions: etiqueta duplicada "${label}"`);
    }
    const path = resolve(item.slice(eq + 1));
    assertAppDir(path);
    versions.push({ label, path });
  }
  if (versions.length < 2) {
    failUsage('uso: --versions requiere al menos dos builds (<label>=<path>) para comparar');
  }
  return versions;
}

function renderVersionsMarkdown(data) {
  const h = data.header;
  const lines = [];
  lines.push('# Comparación de versiones sobre corpus — F6 3.3');
  lines.push('');
  lines.push('## Cabecera');
  lines.push('');
  lines.push(`- **Fecha (UTC):** ${h.date}`);
  lines.push(`- **Node:** ${h.node}`);
  lines.push(`- **Plataforma:** ${h.platform}`);
  lines.push(`- **CPUs:** ${h.cpus} (${h.cpuModel})`);
  lines.push(`- **Corpus:** \`${h.corpus}\``);
  lines.push(`- **Corpus repo:** \`${h.corpusRepo}\``);
  lines.push(`- **Corpus source:** \`${h.corpusSource}\``);
  lines.push(`- **Casos:** ${h.cases}`);
  lines.push(`- **Runs:** ${h.runs}`);
  lines.push('');
  lines.push('## Versiones');
  lines.push('');
  lines.push('| versión | build | commit | app-dir |');
  lines.push('| --- | --- | --- | --- |');
  for (const v of data.versions) {
    lines.push(
      `| ${v.label} | ${v.name}@${v.version} | \`${v.commit}\` | \`${v.appDir}\` |`,
    );
  }
  lines.push('');
  lines.push('## Tabla por caso y versión');
  lines.push('');
  lines.push('| PR | base | head | versión | ms (mediana) | clones | RSS pico | hash |');
  lines.push('| ---: | --- | --- | --- | ---: | ---: | ---: | --- |');
  const samples = data.samples ?? [];
  for (const sample of samples) {
    for (const v of data.versions) {
      const c = (v.cases ?? []).find((row) => row.pr === sample.number);
      if (!c || c.ms == null) {
        lines.push(
          `| ${sample.number} | ${shortSha(sample.baseSha)} | ${shortSha(sample.headSha)} | ${v.label} | no disponible (ver errores) | - | - | - |`,
        );
      } else {
        lines.push(
          `| ${sample.number} | ${shortSha(sample.baseSha)} | ${shortSha(sample.headSha)} | ${v.label} | ${fmtMs(c.ms.median)} | ${c.clones} | ${fmtMb(c.rss.peak)} | \`${shortHash(c.packHash)}\` |`,
        );
      }
    }
  }
  lines.push('');
  lines.push('- clones: medidos con shim de git (invocaciones `git clone`)');
  lines.push('');
  lines.push('## Paridad byte a byte por caso');
  lines.push('');
  for (const sample of samples) {
    const entry = data.parity.bycase[String(sample.number)];
    if (!entry) {
      continue;
    }
    if (entry.identical) {
      lines.push(`- PR #${sample.number}: idéntico`);
    } else {
      const parts = Object.entries(entry.hashes).map(
        ([label, hash]) => `${label}=${shortHash(hash)}`,
      );
      lines.push(`- PR #${sample.number}: ${parts.join(', ')}`);
    }
  }
  lines.push(`- **Resumen:** ${data.parity.identical} de ${data.parity.total} casos idénticos`);
  lines.push('- premisa: los hashes se comparan byte a byte asumiendo la misma canonicalización del pack v1 en las builds comparadas (`computePackHashFor` de cada build); un cambio de esquema aparecería como hash distinto.');
  lines.push('');
  if (Array.isArray(data.errors) && data.errors.length > 0) {
    lines.push('## Errores');
    lines.push('');
    for (const entry of data.errors) {
      lines.push(`- ${entry.version} PR #${entry.pr ?? 'n/d'}: ${entry.error}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

async function runVersionsMode(args, appDir) {
  const versions = parseVersionsArg(args.versions);
  const inputs = await resolveCorpusInputs(
    args,
    appDir,
    versions.map((v) => v.path),
  );
  const { out, jsonPath } = resolveReportPaths(
    args,
    `bench-versions-${timestampUtc()}.md`,
    [ROOT, appDir, inputs.corpusSource, ...versions.map((v) => v.path)],
  );

  const tmp = await mkdtemp(join(tmpdir(), 'tecolote-bench-versions-'));
  const scriptPath = fileURLToPath(import.meta.url);
  const results = [];
  const errors = [];
  try {
    for (const [index, version] of versions.entries()) {
      const childJson = join(tmp, `version-${index}.json`);
      const childMd = join(tmp, `version-${index}.md`);
      const childArgs = [
        scriptPath,
        '--app-dir',
        version.path,
        '--corpus',
        inputs.corpusPath,
        '--corpus-source',
        inputs.corpusSource,
        '--cases',
        String(inputs.cases),
        '--runs',
        String(inputs.runs),
        '--json',
        childJson,
        '--out',
        childMd,
      ];
      let spawnError = null;
      try {
        await execFileAsync(process.execPath, childArgs, {
          env: process.env,
          maxBuffer: 64 * 1024 * 1024,
        });
      } catch (error) {
        // exit 1 con JSON parcial (errores por caso) es válido; se procesa abajo.
        spawnError = error;
      }
      let parsed = null;
      if (existsSync(childJson)) {
        try {
          parsed = JSON.parse(await readFile(childJson, 'utf8'));
        } catch {
          parsed = null;
        }
      }
      if (parsed === null) {
        const detail = spawnError
          ? (spawnError.stderr || spawnError.message || String(spawnError)).trim()
          : 'sin JSON del subproceso';
        errors.push({ version: version.label, pr: null, error: detail });
        continue;
      }
      const build = parsed.build ?? {};
      results.push({
        label: version.label,
        name: build.name ?? 'unknown',
        version: build.version ?? 'unknown',
        commit: build.commit ?? 'sin commit',
        appDir: version.path,
        cases: parsed.cases ?? [],
      });
      for (const entry of parsed.errors ?? []) {
        errors.push({ ...entry, version: version.label });
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  const bycase = {};
  let identical = 0;
  for (const sample of inputs.samples) {
    const hashes = {};
    for (const version of versions) {
      const entry = results.find((r) => r.label === version.label);
      const row = entry?.cases.find((c) => c.pr === sample.number);
      hashes[version.label] = row && typeof row.packHash === 'string' ? row.packHash : null;
    }
    const values = Object.values(hashes);
    const isIdentical =
      versions.length > 0 &&
      values.every((value) => typeof value === 'string') &&
      values.every((value) => value === values[0]);
    if (isIdentical) {
      identical += 1;
    }
    bycase[String(sample.number)] = { identical: isIdentical, hashes };
  }

  const data = {
    header: {
      date: new Date().toISOString(),
      node: process.version,
      platform: `${platform()} ${process.arch} (${release()})`,
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model ?? 'unknown',
      corpus: inputs.corpusPath,
      corpusRepo: inputs.corpusRepo,
      corpusSource: inputs.corpusSource,
      cases: inputs.cases,
      runs: inputs.runs,
    },
    versions: results,
    samples: inputs.samples,
    parity: { bycase, identical, total: inputs.samples.length },
    errors,
  };

  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, renderVersionsMarkdown(data), 'utf8');
  const jsonData = {
    header: data.header,
    versions: data.versions,
    parity: data.parity,
    errors: data.errors,
  };
  if (jsonPath !== null) {
    await mkdir(dirname(jsonPath), { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(jsonData, null, 2)}\n`, 'utf8');
  }
  console.log(`Informe: ${out}`);
  console.log(
    JSON.stringify({
      versions: results.map((v) => ({ label: v.label, name: v.name, version: v.version, commit: v.commit, cases: v.cases })),
      parity: data.parity,
      errors: data.errors,
    }),
  );
  return data.errors.length > 0 ? 1 : 0;
}

async function runCorpusCli(args, appDir) {
  if (args.versions !== undefined) {
    return runVersionsMode(args, appDir);
  }
  return runSingleCorpusMode(args, appDir);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  if (args['app-dir'] !== undefined && typeof args['app-dir'] !== 'string') {
    fail('uso: --app-dir requiere una ruta (string)', 2);
  }
  const appDir = resolve(args['app-dir'] ?? ROOT);
  assertAppDir(appDir);
  if (args.versions !== undefined || args.corpus !== undefined) {
    return await runCorpusCli(args, appDir);
  }

  const source = resolve(args.source ?? ROOT);
  const repo = args.repo ?? 'example/tecolote';
  if (!repo.includes('/')) {
    fail(`--repo debe ser "owner/repo", recibido "${repo}"`);
  }
  const slash = repo.indexOf('/');
  const owner = repo.slice(0, slash);
  const repoName = repo.slice(slash + 1);

  const base = args.base ?? 'HEAD~1';
  const head = args.head ?? 'HEAD';
  const baseSha = await resolveSha(source, base);
  if (baseSha === null) {
    fail(`--base "${base}" no resuelve a un commit en ${source}`);
  }
  const headSha = await resolveSha(source, head);
  if (headSha === null) {
    fail(`--head "${head}" no resuelve a un commit en ${source}`);
  }

  const concurrency = args.concurrency === undefined ? 4 : Number(args.concurrency);
  const runs = args.runs === undefined ? 2 : Number(args.runs);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    fail(`--concurrency debe ser un entero 1-16, recibido "${args.concurrency}"`);
  }
  if (!Number.isInteger(runs) || runs < 1) {
    fail(`--runs debe ser un entero >= 1, recibido "${args.runs}"`);
  }

  // Valida rutas de salida (siempre ambas, antes de crear/escribir nada).
  const scriptRepo = ROOT;
  if (args.out !== undefined && typeof args.out !== 'string') {
    fail('uso: --out requiere una ruta (string)', 2);
  }
  if (args.json !== undefined && typeof args.json !== 'string') {
    fail('uso: --json requiere una ruta (string)', 2);
  }
  const defaultOut = join(
    homedir(),
    '.cache',
    'tecolote',
    'bench',
    `bench-review-runtime-${timestampUtc()}.md`,
  );
  const out = resolve(args.out ?? defaultOut);
  if (isInside(out, scriptRepo) || isInside(out, appDir) || isInside(out, source)) {
    fail(
      `la ruta del informe cae dentro de un checkout git (${out}); usa una ruta fuera del repo`,
      2,
    );
  }
  const jsonPath = args.json !== undefined ? resolve(args.json) : null;
  if (
    jsonPath !== null &&
    (isInside(jsonPath, scriptRepo) || isInside(jsonPath, appDir) || isInside(jsonPath, source))
  ) {
    fail(`la ruta del JSON cae dentro de un checkout git (${jsonPath})`, 2);
  }

  const build = await buildInfo(appDir);

  // Carga de módulos compilados.
  const [{ buildReviewPack, buildReviewPackFromWorktree }, { validateReview }, { computePackHealth }, { createDurablePublicationStore }, { withWorktree }, { ReviewContext, withReviewLease }] =
    await Promise.all([
      loadDist(appDir, 'review/pack.js'),
      loadDist(appDir, 'review/validate.js'),
      loadDist(appDir, 'review/pack-health.js'),
      loadDist(appDir, 'review/publication-store.js'),
      loadDist(appDir, 'review/worktree.js'),
      loadDist(appDir, 'review/context.js'),
    ]);

  const author = 'benchmark-author';
  const publisher = 'tecolote-review';
  const counter = makeCounter();
  const acquireOptions = (h) => ({
    owner,
    repo: repoName,
    headSha: h,
    worktree: { source, baseSha, headSha: h, prNumber: 1 },
  });

  const data = {
    header: {
      date: new Date().toISOString(),
      node: process.version,
      platform: `${platform()} ${process.arch} (${release()})`,
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model ?? 'unknown',
      source,
      base: baseSha,
      head: headSha,
      concurrency,
      runs,
      build,
    },
    clones: null,
    pack: null,
    validate: null,
    concurrency: null,
    store: null,
    decision32: null,
    errors: [],
  };

  const scenarios = []; // {name, fn} con errores capturados

  // ---- Escenario 1: clones efectivos (1 vs 2) ---------------------------
  scenarios.push({
    name: 'clones',
    async fn() {
      const result = { shared: 0, separate: 0 };

      // Hoy: un solo lease compartido (pack + validación) → 1 clone.
      const sharedCounter = makeCounter();
      const sharedCtx = instrumentedContext(ReviewContext, withWorktree, sharedCounter);
      await withReviewLease(sharedCtx, acquireOptions(headSha), async (c) => {
        const pack = await buildReviewPackFromWorktree({
          headDir: c.path,
          mergeBase: c.mergeBase,
          repo,
          prNumber: 1,
          baseSha,
          headSha,
          ci: CI_UNAVAILABLE,
          runChecks: false,
        });
        const review = buildValidReviewV1(pack, headSha, computePackHealth);
        await assertValidReview(validateReview, review, {
          headDir: c.path,
          author,
          publisher,
          expectedHeadSha: headSha,
          expectedPackHash: pack.pack_hash,
          pack,
        });
      });
      result.shared = sharedCounter.n;

      // Antes: pack en un lease (ctxA) + validación en otro lease (ctxB) → 2 clones.
      const separateCounter = makeCounter();
      const ctxA = instrumentedContext(ReviewContext, withWorktree, separateCounter);
      const ctxB = instrumentedContext(ReviewContext, withWorktree, separateCounter);
      const packA = await buildReviewPack({
        source,
        repo,
        prNumber: 1,
        baseSha,
        headSha,
        ci: CI_UNAVAILABLE,
        runChecks: false,
        context: ctxA,
      });
      const reviewA = buildValidReviewV1(packA, headSha, computePackHealth);
      await withReviewLease(ctxB, acquireOptions(headSha), async (c) => {
        await assertValidReview(validateReview, reviewA, {
          headDir: c.path,
          author,
          publisher,
          expectedHeadSha: headSha,
          expectedPackHash: packA.pack_hash,
          pack: packA,
        });
      });
      result.separate = separateCounter.n;

      if (result.shared !== 1 || result.separate !== 2) {
        throw new Error(
          `clones inesperados: shared=${result.shared} (esperado 1), separate=${result.separate} (esperado 2)`,
        );
      }
      return result;
    },
  });

  // ---- Escenario 2: latencia pack frío vs caliente ----------------------
  scenarios.push({
    name: 'pack-latency',
    async fn() {
      const cold = [];
      for (let i = 0; i < runs; i += 1) {
        const freshCtx = instrumentedContext(ReviewContext, withWorktree, makeCounter());
        const { ms } = await timed(() =>
          buildReviewPack({
            source,
            repo,
            prNumber: 1,
            baseSha,
            headSha,
            ci: CI_UNAVAILABLE,
            runChecks: false,
            context: freshCtx,
          }),
        );
        cold.push(ms);
      }

      const warm = [];
      const warmCtx = instrumentedContext(ReviewContext, withWorktree, makeCounter());
      await withReviewLease(warmCtx, acquireOptions(headSha), async (c) => {
        // Warmup no medido: deja el worktree con índice de símbolos ya construido.
        await buildReviewPackFromWorktree({
          headDir: c.path,
          mergeBase: c.mergeBase,
          repo,
          prNumber: 1,
          baseSha,
          headSha,
          ci: CI_UNAVAILABLE,
          runChecks: false,
        });
        for (let i = 0; i < runs; i += 1) {
          const { ms } = await timed(() =>
            buildReviewPackFromWorktree({
              headDir: c.path,
              mergeBase: c.mergeBase,
              repo,
              prNumber: 1,
              baseSha,
              headSha,
              ci: CI_UNAVAILABLE,
              runChecks: false,
            }),
          );
          warm.push(ms);
        }
      });

      return {
        cold: { runs: cold, median: median(cold) },
        warm: { runs: warm, median: median(warm) },
      };
    },
  });

  // ---- Escenario 3: latencia validate (función pura, sin caché) ---------
  scenarios.push({
    name: 'validate-latency',
    async fn() {
      const ctx = instrumentedContext(ReviewContext, withWorktree, makeCounter());
      const lease = await ctx.acquire(acquireOptions(headSha));
      try {
        const c = lease.worktree;
        const pack = await buildReviewPackFromWorktree({
          headDir: c.path,
          mergeBase: c.mergeBase,
          repo,
          prNumber: 1,
          baseSha,
          headSha,
          ci: CI_UNAVAILABLE,
          runChecks: false,
        });
        const review = buildValidReviewV1(pack, headSha, computePackHealth);
        const options = {
          headDir: c.path,
          author,
          publisher,
          expectedHeadSha: headSha,
          expectedPackHash: pack.pack_hash,
          pack,
        };

        // Llamada medida del escenario (ya hubo 2 en el escenario 1; actúa de sanity: falla si no es válida).
        const cold = await timed(() => validateReview(review, options));
        if (cold.value.valid !== true) {
          const errors = (cold.value.errors ?? [])
            .map((e) => `${e.field}: ${e.message}`)
            .join(' | ');
          throw new Error(`Review v1 construido no es válido: ${errors || 'sin detalles'}`);
        }

        const warm = [];
        for (let i = 0; i < runs; i += 1) {
          const { ms } = await timed(() => validateReview(review, options));
          warm.push(ms);
        }

        return { cold: cold.ms, warm: { runs: warm, median: median(warm) }, valid: true };
      } finally {
        await lease.dispose();
      }
    },
  });

  // ---- Escenario 4: concurrencia N --------------------------------------
  scenarios.push({
    name: 'concurrency',
    async fn() {
      // Pares (base, head) distintos derivados del historial de `--source`.
      const pairs = [];
      const seen = new Set();
      let window = concurrency;
      while (pairs.length < concurrency && window <= concurrency * 20) {
        const shas = await revList(source, window, headSha);
        for (const sha of shas) {
          if (pairs.length >= concurrency) {
            break;
          }
          if (seen.has(sha)) {
            continue;
          }
          const parent = await parentOf(source, sha);
          if (parent !== null && parent !== '') {
            pairs.push({ base: parent, head: sha });
            seen.add(sha);
          }
        }
        window += concurrency;
      }
      if (pairs.length < concurrency) {
        throw new Error(
          `heads distintos: solo se encontraron ${pairs.length} de ${concurrency} pares base/head en el historial de --source`,
        );
      }

      // Heads distintos: contexto compartido, N claves distintas → N clones.
      const distinctCounter = makeCounter();
      const distinctCtx = instrumentedContext(ReviewContext, withWorktree, distinctCounter);
      const distinct = await withRssSampling(async () => {
        const start = process.hrtime.bigint();
        const outcomes = await Promise.all(
          pairs.map(async ({ base: b, head: h }) => {
            try {
              await buildReviewPack({
                source,
                repo,
                prNumber: 1,
                baseSha: b,
                headSha: h,
                ci: CI_UNAVAILABLE,
                runChecks: false,
                context: distinctCtx,
              });
              return { ok: true };
            } catch (error) {
              return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
          }),
        );
        const wall = Number(process.hrtime.bigint() - start) / 1e6;
        return { wall, outcomes };
      });

      // Mismo head/base: mismo key → singleflight → 1 clone.
      const sameCounter = makeCounter();
      const sameCtx = instrumentedContext(ReviewContext, withWorktree, sameCounter);
      const same = await withRssSampling(async () => {
        const start = process.hrtime.bigint();
        const outcomes = await Promise.all(
          Array.from({ length: concurrency }, async () => {
            try {
              await buildReviewPack({
                source,
                repo,
                prNumber: 1,
                baseSha,
                headSha,
                ci: CI_UNAVAILABLE,
                runChecks: false,
                context: sameCtx,
              });
              return { ok: true };
            } catch (error) {
              return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
          }),
        );
        const wall = Number(process.hrtime.bigint() - start) / 1e6;
        return { wall, outcomes };
      });

      return {
        distinct: {
          wall: distinct.wall,
          clones: distinctCounter.n,
          errors: distinct.outcomes.filter((o) => !o.ok).length,
          rss: { before: distinct.before, peak: distinct.peak, after: distinct.after },
        },
        same: {
          wall: same.wall,
          clones: sameCounter.n,
          errors: same.outcomes.filter((o) => !o.ok).length,
        },
      };
    },
  });

  // ---- Escenario 5: tienda durable --------------------------------------
  scenarios.push({
    name: 'store',
    async fn() {
      const dir = await mkdtemp(join(tmpdir(), 'tecolote-bench-store-'));
      try {
        const filePath = join(dir, 'store.json');
        const rows = [];
        for (const k of [1, 10, 100, 1000]) {
          const store = createDurablePublicationStore({ filePath });
          const start = process.hrtime.bigint();
          for (let i = 0; i < k; i += 1) {
            const key = `bench-key-${i}`;
            store.begin(key);
            store.complete(key, { review_id: i + 1 });
          }
          const totalMs = Number(process.hrtime.bigint() - start) / 1e6;
          const file = await stat(filePath);
          const mutations = k * 2;
          rows.push({
            k,
            bytes: file.size,
            msPerMutation: totalMs / mutations,
          });
        }
        return rows;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  });

  // Ejecuta los escenarios en orden, capturando el error de cada uno.
  for (const scenario of scenarios) {
    try {
      const value = await scenario.fn();
      if (scenario.name === 'clones') data.clones = value;
      else if (scenario.name === 'pack-latency') data.pack = value;
      else if (scenario.name === 'validate-latency') data.validate = value;
      else if (scenario.name === 'concurrency') data.concurrency = value;
      else if (scenario.name === 'store') data.store = value;
    } catch (error) {
      data.errors.push({ scenario: scenario.name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const scenarioErrors = data.errors;
  data.decision32 = computeDecision32(data, concurrency);

  // El informe se escribe siempre (con los escenarios que sí terminaron) y,
  // si hubo errores, el script sale 1.
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, renderMarkdown(data), 'utf8');
  if (jsonPath !== null) {
    await mkdir(dirname(jsonPath), { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  }

  const summary = {
    clones: data.clones,
    pack_ms: data.pack,
    validate_ms: data.validate,
    concurrency: data.concurrency,
    store_bytes: Object.fromEntries((data.store ?? []).map((r) => [r.k, r.bytes])),
    decision32: data.decision32,
    errors: scenarioErrors,
  };
  console.log(`Informe: ${out}`);
  console.log(JSON.stringify(summary));

  return scenarioErrors.length > 0 ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(`error fatal: ${error instanceof Error ? error.stack : String(error)}`);
    process.exitCode = 1;
  },
);
