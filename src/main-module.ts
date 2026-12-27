import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * True when the module at `moduleUrl` is the script Node was asked to run.
 *
 * `npm`/`pnpm` install bins as symlinks, so `process.argv[1]` is the link path
 * while `import.meta.url` is usually the real file behind it. Both sides are
 * canonicalized; the raw comparison is kept for `--preserve-symlinks-main`,
 * where `import.meta.url` stays on the link path.
 */
export function isMainModule(executedPath: string | undefined, moduleUrl: string): boolean {
  if (!executedPath) {
    return false;
  }
  if (pathToFileURL(executedPath).href === moduleUrl) {
    return true;
  }
  try {
    return canonicalPath(executedPath) === canonicalPath(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
