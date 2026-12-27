#!/usr/bin/env node
/**
 * Helpers v3 para eval-review.py: construye un ReviewPack congelado desde un
 * snapshot local y valida un Review JSON con el mismo validateReview del producto.
 *
 * Uso:
 *   node evals/eval_tools.mjs pack --repo-dir <dir> --repo <owner/repo> --pr <n> \
 *        --base <sha40> --head <sha40> --out <pack.json>
 *   node evals/eval_tools.mjs validate --review <review.json> --head-dir <snapshot> \
 *        --pack <pack.json> --author <login> --out <validation.json>
 *
 * La identidad esperada (head y pack_hash) sale SIEMPRE del fixture (`--pack` y el
 * HEAD real de `--head-dir`), nunca del propio Review: alimentarla del Review hace
 * que el eval se compare consigo mismo y no pueda fallar por identidad.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'dist');

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const args = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = value;
        i += 1;
      }
    }
  }
  return { cmd, args };
}

async function loadDist(rel) {
  return import(pathToFileURL(resolve(DIST, rel)).href);
}

const { cmd, args } = parseArgs(process.argv.slice(2));

if (cmd === 'pack') {
  const required = ['repo-dir', 'repo', 'base', 'head', 'out'];
  for (const key of required) {
    if (!args[key]) {
      console.error(`missing --${key}`);
      process.exit(2);
    }
  }
  const { buildReviewPack } = await loadDist('review/pack.js');
  const pack = await buildReviewPack({
    source: resolve(args['repo-dir']),
    repo: args.repo,
    prNumber: Number(args.pr || 0),
    baseSha: args.base,
    headSha: args.head,
    ci: {
      state: 'unavailable',
      total_count: 0,
      statuses: [],
      error: 'eval offline snapshot: CI not available',
    },
    runChecks: false,
    timeoutMs: 120_000,
  });
  await writeFile(args.out, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    pack_hash: pack.pack_hash,
    head_sha: pack.head_sha,
    changed_files: pack.changed_files.length,
    specs_status: pack.specs.status,
  }));
  process.exit(0);
}

if (cmd === 'evidence') {
  const required = ['snapshot', 'path', 'line'];
  for (const key of required) {
    if (!args[key]) {
      console.error(`missing --${key}`);
      process.exit(2);
    }
  }
  const { createHash } = await import('node:crypto');
  const { realpath, readFile, stat } = await import('node:fs/promises');
  const { isAbsolute, relative, resolve: resolvePath } = await import('node:path');
  const snap = await realpath(resolve(args.snapshot));
  const full = await realpath(resolvePath(snap, args.path));
  const rel = relative(snap, full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    console.error('path fuera del snapshot');
    process.exit(2);
  }
  if (!(await stat(full)).isFile()) {
    console.error('no es archivo');
    process.exit(2);
  }
  const raw = await readFile(full);
  const content = raw.toString('utf8');
  const lines = content.split('\n');
  if (content.endsWith('\n')) lines.pop();
  const start = Number(args.line);
  const end = args.end ? Number(args.end) : undefined;
  if (!Number.isInteger(start) || start < 1 || start > lines.length || (end !== undefined && (!Number.isInteger(end) || end < start || end > lines.length))) {
    console.error('rango fuera de bounds');
    process.exit(2);
  }
  const cited = lines.slice(start - 1, end ?? start).join('\n');
  const quote = cited.split(/\s+/).filter(Boolean).join(' ');
  const out = {
    path: rel.replace(/\\/g, '/'),
    line: start,
    quote,
    content_sha256: createHash('sha256').update(raw).digest('hex'),
  };
  if (end !== undefined) out.end_line = end;
  console.log(JSON.stringify(out));
  process.exit(0);
}

if (cmd === 'validate') {
  if (args['expected-from-review']) {
    console.error(
      'expected-from-review is forbidden: identity values must come from the fixture pack and HEAD, not the review',
    );
    process.exit(2);
  }
  const required = ['review', 'head-dir', 'author', 'out', 'pack'];
  for (const key of required) {
    if (!args[key]) {
      console.error(
        key === 'pack'
          ? 'missing --pack: expected identity must come from the fixture pack, not the review'
          : `missing --${key}`,
      );
      process.exit(2);
    }
  }
  const { execFileSync } = await import('node:child_process');
  const headDir = resolve(args['head-dir']);
  const pack = JSON.parse(await readFile(args.pack, 'utf8'));
  if (typeof pack.pack_hash !== 'string' || typeof pack.head_sha !== 'string') {
    console.error('pack fixture lacks pack_hash or head_sha');
    process.exit(2);
  }
  const realHead = execFileSync('git', ['-C', headDir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  if (pack.head_sha !== realHead) {
    console.error(`pack.head_sha ${pack.head_sha} does not match HEAD ${realHead} of ${headDir}`);
    process.exit(2);
  }
  const { validateReview } = await loadDist('review/validate.js');
  const review = JSON.parse(await readFile(args.review, 'utf8'));
  const report = await validateReview(review, {
    headDir,
    author: args.author,
    publisher: 'tecolote-review',
    expectedHeadSha: realHead,
    expectedPackHash: pack.pack_hash,
    // El pack del fixture habilita también la regla de salud (ARQ-4/F4): todo
    // hecho attention|blocking (p. ej. ci.unavailable offline) exige acknowledgment.
    pack,
  });
  const shaped = {
    valid: report.valid,
    errors: report.errors ?? [],
    review: report.review ?? null,
    findings: report.findings ?? [],
    evidence: report.evidence ?? [],
    downgrades: report.downgrades ?? [],
    verdict: report.verdict?.value ?? null,
    event: report.event ?? null,
  };
  await writeFile(args.out, `${JSON.stringify(shaped, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    valid: shaped.valid,
    errors: shaped.errors.length,
    verdict: shaped.verdict,
    event: shaped.event,
    downgrades: shaped.downgrades.length,
    evidence_invalid: (shaped.evidence || []).filter((e) => e && e.valid === false).length,
  }));
  process.exit(0);
}

console.error('usage: eval_tools.mjs <pack|validate> ...');
process.exit(2);
