import { describe, expect, it } from 'vitest';
import { createReviewCache } from '../review/cache.js';
import {
  FindingCategory,
  FindingOrigin,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type ReviewCacheEntry,
  type ReviewCacheKey,
  type ValidatedReview,
} from '../types/review.types.js';

function key(overrides: Partial<ReviewCacheKey> = {}): ReviewCacheKey {
  return {
    owner: 'octo',
    repo: 'test-repo',
    head_sha: 'h'.repeat(40),
    source_hash: 'p'.repeat(64),
    prompt_hash: 'q'.repeat(64),
    model_id: 'model-a',
    ...overrides,
  };
}

function review(overrides: Partial<ValidatedReview> = {}): ValidatedReview {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: 'h'.repeat(40),
    pack_hash: 'p'.repeat(64),
    findings: [
      {
        id: 'F-1',
        severity: ReviewSeverity.Nit,
        category: FindingCategory.Correctness,
        origin: FindingOrigin.Tool,
        path: 'src/a.ts',
        start_line: 1,
        summary: 'summary',
        evidence: [],
      },
    ],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    ...overrides,
  };
}

function entry(overrides: Partial<ReviewCacheEntry> = {}): ReviewCacheEntry {
  return {
    schema_version: ReviewSchemaVersion.V1,
    review: review(),
    rendered: { body: '# body\n', inline_comments: [] },
    ...overrides,
  };
}

describe('createReviewCache', () => {
  it('hit reusa review + rendered almacenados', () => {
    const cache = createReviewCache();
    const stored = entry({ rendered: { body: 'stored body', inline_comments: [] } });
    cache.set(key(), stored);

    const lookup = cache.get(key());

    expect(lookup.hit).toBe(true);
    expect(lookup.reason).toBeNull();
    expect(lookup.entry).toBe(stored);
    expect(lookup.entry?.review).toBe(stored.review);
    expect(lookup.entry?.rendered.body).toBe('stored body');
  });

  it('miss sin entrada', () => {
    const cache = createReviewCache();
    const lookup = cache.get(key());

    expect(lookup.hit).toBe(false);
    expect(lookup.entry).toBeNull();
    expect(lookup.reason).toBe('miss');
  });

  it.each([
    ['owner', { owner: 'other' }],
    ['repo', { repo: 'other-repo' }],
    ['head_sha', { head_sha: 'x'.repeat(40) }],
    ['source_hash', { source_hash: 'y'.repeat(64) }],
    ['prompt_hash', { prompt_hash: 'z'.repeat(64) }],
    ['model_id', { model_id: 'model-b' }],
  ])('miss si cambia %s', (_field, overrides) => {
    const cache = createReviewCache();
    cache.set(key(), entry());

    const lookup = cache.get(key(overrides));

    expect(lookup.hit).toBe(false);
    expect(lookup.reason).toBe('miss');
  });

  it('force regenera (miss con reason force) aunque exista', () => {
    const cache = createReviewCache();
    cache.set(key(), entry());

    const lookup = cache.get(key(), { force: true });

    expect(lookup.hit).toBe(false);
    expect(lookup.entry).toBeNull();
    expect(lookup.reason).toBe('force');
  });

  it('schema_version mismatch ⇒ miss con reason schema_version_mismatch', () => {
    const cache = createReviewCache();
    cache.set(key(), entry({ schema_version: '99' }));

    const lookup = cache.get(key());

    expect(lookup.hit).toBe(false);
    expect(lookup.entry).toBeNull();
    expect(lookup.reason).toBe('schema_version_mismatch');
  });

  it('clear limpia el caché', () => {
    const cache = createReviewCache();
    cache.set(key(), entry());
    expect(cache.get(key()).hit).toBe(true);

    cache.clear();

    expect(cache.get(key()).hit).toBe(false);
    expect(cache.get(key()).reason).toBe('miss');
  });

  it('v2: hit con source_hash y schema_version "2" aunque cambie el evidence_hash (D7)', () => {
    const cache = createReviewCache();
    const v2Entry = entry({
      schema_version: ReviewSchemaVersion.V2,
      review: review({
        schema_version: ReviewSchemaVersion.V2,
        pack_hash: undefined,
        source_hash: 'p'.repeat(64),
        evidence_hash: 'e'.repeat(64),
      } as never),
      evidence_hash: 'e'.repeat(64),
    });
    cache.set(key(), v2Entry);

    const lookup = cache.get(key(), { schema_version: ReviewSchemaVersion.V2 });

    expect(lookup.hit).toBe(true);
    expect(lookup.reason).toBeNull();
    expect(lookup.entry?.evidence_hash).toBe('e'.repeat(64));
    // Mismo source_hash con otro evidence_hash: la clave no cambia ⇒ sigue hit.
    expect(cache.get(key(), { schema_version: ReviewSchemaVersion.V2 }).hit).toBe(true);
  });

  it('una entrada v2 no sirve a un lookup v1 y viceversa (schema_version_mismatch)', () => {
    const cache = createReviewCache();
    cache.set(key(), entry({ schema_version: ReviewSchemaVersion.V2 }));

    expect(cache.get(key())).toEqual({
      hit: false,
      entry: null,
      reason: 'schema_version_mismatch',
    });
    expect(cache.get(key(), { schema_version: ReviewSchemaVersion.V2 }).hit).toBe(true);
  });

  it('acepta un Map inyectado y comparte entradas entre instancias', () => {
    const store = new Map<string, ReviewCacheEntry>();
    const first = createReviewCache(store);
    const stored = entry({ rendered: { body: 'persisted body', inline_comments: [] } });
    first.set(key(), stored);

    const second = createReviewCache(store);
    const lookup = second.get(key());

    expect(lookup.hit).toBe(true);
    expect(lookup.entry?.rendered.body).toBe('persisted body');
  });
});
