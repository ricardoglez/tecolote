/** Flags parseados del CLI `review-pack` (change `reconcile-review-contracts`). */
import type { PackVersion } from './review.types.js';

export interface CliFlags {
  owner?: string;
  repo?: string;
  number?: number;
  headSha?: string;
  runChecks: boolean;
  help: boolean;
  packVersion?: PackVersion;
  error?: string;
}
