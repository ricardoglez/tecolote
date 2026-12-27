/**
 * Registry de adaptadores de analizadores (F4).
 *
 * Detecta los adapters configurados en el head (tsc si `tsconfig.json`,
 * ast-grep si `.tecolote/rules/sgconfig.y(a)ml`, y un adapter de policy por
 * cada `policy.checks[]`) y los ejecuta secuencialmente devolviendo
 * `ReviewCoverage` + `Diagnostic[]` con orden y dedupe canónicos.
 */

import { CoverageStatus } from '../../types/review.types.js';
import type { Diagnostic, ReviewCoverage } from '../../types/review.types.js';
import { createAstGrepAdapter } from './ast-grep.js';
import { createDependencyCruiserAdapter } from './dependency-cruiser.js';
import { createEslintAdapter } from './eslint.js';
import { createKnipAdapter } from './knip.js';
import { compareByTool, sortAndDedupeDiagnostics } from './normalize.js';
import { createPolicyCheckAdapter } from './policy-check.js';
import { createTscAdapter } from './tsc.js';
import type { AnalyzerAdapter, AnalyzerContext } from './types.js';

/** Detecta los adapters configurados en el head (sin ejecutar binarios). */
export async function detectAnalyzers(ctx: AnalyzerContext): Promise<AnalyzerAdapter[]> {
  const adapters: AnalyzerAdapter[] = [];

  const tsc = createTscAdapter();
  if (await tsc.configured?.(ctx)) {
    adapters.push(tsc);
  }

  const astGrep = createAstGrepAdapter();
  if (await astGrep.configured?.(ctx)) {
    adapters.push(astGrep);
  }

  const knip = createKnipAdapter();
  if (await knip.configured?.(ctx)) {
    adapters.push(knip);
  }

  const dependencyCruiser = createDependencyCruiserAdapter();
  if (await dependencyCruiser.configured?.(ctx)) {
    adapters.push(dependencyCruiser);
  }

  const eslint = createEslintAdapter();
  if (await eslint.configured?.(ctx)) {
    adapters.push(eslint);
  }

  for (const check of ctx.policy.checks) {
    adapters.push(createPolicyCheckAdapter(check));
  }

  return adapters;
}

/**
 * Ejecuta secuencialmente los adapters dados. Con `runChecks: false` no se
 * ejecuta ningún binario (ni version/available) y cada adapter se registra
 * `skipped` con `run_checks disabled`. Un fallo de un adapter nunca rompe el
 * pack: se registra `unavailable` y se continúa con los demás.
 */
export async function runAnalyzers(
  adapters: AnalyzerAdapter[],
  ctx: AnalyzerContext,
): Promise<{ coverage: ReviewCoverage; diagnostics: Diagnostic[] }> {
  const analyzers = [];
  const diagnostics: Diagnostic[] = [];

  for (const adapter of adapters) {
    if (!ctx.runChecks) {
      analyzers.push(adapter.coverage(CoverageStatus.Skipped, { reason: 'run_checks disabled' }));
      continue;
    }

    try {
      // Preflight: `available()` sin ejecutar el check principal. Evita el doble
      // spawn en ENOENT y usa de verdad el contrato de disponibilidad.
      const availability = await adapter.available(ctx);
      if (!availability.available) {
        analyzers.push(
          adapter.coverage(availability.status ?? CoverageStatus.Unavailable, {
            version: availability.version,
            reason: availability.reason,
          }),
        );
        continue;
      }
      const result = await adapter.run({ ...ctx, preflightVersion: availability.version ?? null });
      analyzers.push(result.coverage);
      diagnostics.push(...result.diagnostics);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      analyzers.push(
        adapter.coverage(CoverageStatus.Unavailable, {
          reason: `adapter ${adapter.id} failed: ${reason}`,
        }),
      );
    }
  }

  analyzers.sort(compareByTool);

  return {
    coverage: { analyzers },
    diagnostics: sortAndDedupeDiagnostics(diagnostics),
  };
}
