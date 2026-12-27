#!/usr/bin/env node
import { isMainModule } from '../main-module.js';
import { Client } from '../client.js';
import { buildPack } from '../review/pack-service.js';
import { PackVersion } from '../types/review.types.js';
import type { CliFlags } from '../types/cli.types.js';
import type { ReviewPackCliDeps, ReviewPackClient } from '../types/review.types.js';

const USAGE = [
  'Usage: tecolote-review-pack --owner <owner> --repo <repo> --number <pr> [--head-sha <sha>] [--run-checks] [--pack-version <v1|v2>]',
  '',
  'Build a deterministic ReviewPack JSON for a Gitea pull request and print it',
  'to stdout. Reads GITEA_BASE_URL and GITEA_TOKEN from the environment.',
  '',
  'Options:',
  '  --owner <owner>       Repository owner (required)',
  '  --repo <repo>         Repository name (required)',
  '  --number <pr>         Pull request number (required)',
  '  --head-sha <sha>      Expected head commit SHA (optional, validated when given)',
  '  --run-checks          Run configured analyzers/checks inside the isolated',
  '                        worktree (opt-in; default off)',
  '  --pack-version <v>    Pack version: v1 (default, pack_hash) or v2',
  '                        (source_hash/evidence_hash)',
  '  -h, --help            Show this help',
].join('\n');

function parseFlags(argv: string[]): CliFlags {
  const flags: CliFlags = { help: false, runChecks: false };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let key = raw;
    let inline: string | undefined;
    const eq = raw.indexOf('=');
    if (eq !== -1) {
      key = raw.slice(0, eq);
      inline = raw.slice(eq + 1);
    }

    const readValue = (): string | undefined => {
      if (inline !== undefined) {
        return inline;
      }
      if (i + 1 >= argv.length) {
        return undefined;
      }
      i += 1;
      return argv[i];
    };

    switch (key) {
      case '-h':
      case '--help':
        flags.help = true;
        break;
      case '--owner':
        flags.owner = readValue();
        break;
      case '--repo':
        flags.repo = readValue();
        break;
      case '--number': {
        const value = readValue();
        flags.number = value === undefined ? undefined : Number.parseInt(value, 10);
        break;
      }
      case '--head-sha':
        flags.headSha = readValue();
        break;
      case '--run-checks':
        flags.runChecks = true;
        break;
      case '--pack-version': {
        const value = readValue();
        if (value === PackVersion.V1) {
          flags.packVersion = PackVersion.V1;
        } else if (value === PackVersion.V2) {
          flags.packVersion = PackVersion.V2;
        } else {
          flags.error = `Invalid --pack-version: ${value ?? '(missing)'} (expected v1 or v2)`;
          return flags;
        }
        break;
      }
      default:
        flags.error = `Unknown option: ${raw}`;
        return flags;
    }
  }
  return flags;
}

/**
 * Ejecuta el CLI `review-pack` sin gateway MCP: resuelve el PR, valida el
 * `head_sha` opcional, toma el snapshot de CI, construye el pack y lo imprime
 * como JSON en stdout. Errores a stderr con exit code != 0.
 */
export async function runReviewPackCli(
  argv: string[],
  deps: ReviewPackCliDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(`${text}\n`));

  const flags = parseFlags(argv);

  if (flags.help) {
    stdout(USAGE);
    return 0;
  }
  if (flags.error) {
    stderr(flags.error);
    stderr(USAGE);
    return 2;
  }
  if (!flags.owner || !flags.repo || flags.number === undefined) {
    stderr('Missing required flags: --owner, --repo, --number');
    stderr(USAGE);
    return 2;
  }
  if (!Number.isInteger(flags.number) || flags.number <= 0) {
    stderr('--number must be a positive integer');
    return 2;
  }

  if (!deps.client) {
    stderr('Internal error: runReviewPackCli requires an explicit client (use main).');
    return 1;
  }

  try {
    const client: ReviewPackClient = deps.client;
    const pack = await buildPack(
      {
        owner: flags.owner,
        repo: flags.repo,
        number: flags.number,
        headSha: flags.headSha,
        runChecks: flags.runChecks,
        packVersion: flags.packVersion,
        token: deps.token,
        source: deps.source,
        baseUrl: deps.baseUrl,
        env: deps.env,
      },
      { client, builder: deps.builder },
    );

    stdout(JSON.stringify(pack, null, 2));
    return 0;
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** Composition root del CLI: construye el `Client` con el entorno y delega en `runReviewPackCli`. */
export async function main(argv: string[]): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    return runReviewPackCli(argv, {});
  }
  let client: Client;
  try {
    client = new Client({
      baseUrl: process.env.GITEA_BASE_URL,
      token: process.env.GITEA_TOKEN,
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  return runReviewPackCli(argv, { client, env: process.env });
}


if (isMainModule(process.argv[1], import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
