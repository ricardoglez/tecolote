import { describe, expect, it, vi } from 'vitest';
import { createReviewCache, defaultReviewCache } from '../../review/cache.js';
import { getCachedReview } from '../../tools/get-cached-review.js';
import { ReviewSchemaVersion } from '../../types/review.types.js';
import type { ReviewCacheKey, ReviewCacheEntry, ReviewPackClient } from '../../types/review.types.js';

const HEAD = 'a'.repeat(40);
const BASE = '0'.repeat(40);
const PACK_HASH = 'p'.repeat(64);
const SOURCE_HASH = 's'.repeat(64);

function makeClient(overrides: Partial<ReviewPackClient> = {}): ReviewPackClient {
  return {
    getPR: vi.fn(async () => ({
      number: 7,
      user: { login: 'octo' },
      head: { sha: HEAD, ref: 'feat' },
      base: { sha: BASE, ref: 'archivo-redactor' },
    })),
    getCommitStatus: vi.fn(async () => ({ state: 'success', total_count: 0, statuses: [] })),
    getBaseUrl: () => 'https://gitea.example.com',
    ...overrides,
  } as unknown as ReviewPackClient;
}

const ARGS = { owner: 'octo', repo: 'tecolote-sandbox', number: 7 };

function cacheKey(overrides: Partial<ReviewCacheKey> = {}): ReviewCacheKey {
  return {
    owner: 'octo',
    repo: 'tecolote-sandbox',
    head_sha: HEAD,
    source_hash: PACK_HASH,
    prompt_hash: 'h'.repeat(64),
    model_id: 'deepseek-v4.1-flash',
    ...overrides,
  };
}

function entry(schema_version: string = ReviewSchemaVersion.V1): ReviewCacheEntry {
  return {
    schema_version,
    review: {
      schema_version,
      head_sha: HEAD,
      pack_hash: PACK_HASH,
      findings: [],
      verdict: { value: 'looks_good', event: 'comment', reasons: [] },
    } as never,
    rendered: { body: 'cuerpo renderizado', comments: [] } as never,
    evidence: [],
    downgrades: [],
  };
}

function canonicalKey(key: ReviewCacheKey): string {
  return JSON.stringify([
    key.owner,
    key.repo,
    key.head_sha,
    key.source_hash,
    key.prompt_hash,
    key.model_id,
  ]);
}

describe('get_cached_review (F6 T6.2, review 376)', () => {
  it('miss sin entrada es resultado normal (status miss, sin isError) y no construye pack', async () => {
    const cache = createReviewCache();
    const builder = vi.fn();
    const res = await getCachedReview(makeClient(), ARGS, { cache, builder } as never);
    expect(res.isError).toBeUndefined();
    const payload = JSON.parse(res.content[0].text as string);
    expect(payload).toMatchObject({ status: 'miss', reason: 'miss' });
    expect(builder).not.toHaveBeenCalled();
  });

  it('hit con prompt_hash y model_id devuelve la review validada y su render', async () => {
    const cache = createReviewCache();
    const key = cacheKey();
    cache.set(key, entry());

    const res = await getCachedReview(
      makeClient(),
      { ...ARGS, prompt_hash: key.prompt_hash, model_id: key.model_id },
      { cache },
    );
    expect(res.isError).toBeUndefined();
    const payload = JSON.parse(res.content[0].text as string);
    expect(payload.status).toBe('hit');
    expect(payload.schema_version).toBe(ReviewSchemaVersion.V1);
    expect(payload.review.head_sha).toBe(HEAD);
    expect(payload.rendered.body).toBe('cuerpo renderizado');
    expect(payload.evidence).toEqual([]);
    expect(payload.downgrades).toEqual([]);
  });

  it('sin prompt_hash/model_id toma la última clave validada de ese head', async () => {
    const cache = createReviewCache();
    cache.set(cacheKey({ prompt_hash: '1'.repeat(64), model_id: 'model-a' }), entry());
    cache.set(cacheKey({ prompt_hash: '2'.repeat(64), model_id: 'model-b' }), entry());
    const res = await getCachedReview(makeClient(), ARGS, { cache });
    expect(JSON.parse(res.content[0].text as string).status).toBe('hit');
  });

  it('identidad parcial (sólo prompt_hash o sólo model_id) filtra y no ignora el filtro (review 376 F-2)', async () => {
    const cache = createReviewCache();
    const a = cacheKey({ prompt_hash: '1'.repeat(64), model_id: 'model-a' });
    const b = cacheKey({ prompt_hash: '2'.repeat(64), model_id: 'model-b' });
    cache.set(a, entry());
    cache.set(b, entry());

    const resA = await getCachedReview(makeClient(), { ...ARGS, prompt_hash: a.prompt_hash }, { cache });
    expect(JSON.parse(resA.content[0].text as string).status).toBe('hit');

    const resB = await getCachedReview(makeClient(), { ...ARGS, model_id: 'model-b' }, { cache });
    expect(JSON.parse(resB.content[0].text as string).status).toBe('hit');

    const resNone = await getCachedReview(makeClient(), { ...ARGS, prompt_hash: 'f'.repeat(64) }, { cache });
    expect(JSON.parse(resNone.content[0].text as string)).toMatchObject({ status: 'miss', reason: 'miss' });
  });

  it('force ⇒ miss con reason force y no consulta la caché ni Gitea', async () => {
    const cache = createReviewCache();
    cache.set(cacheKey(), entry());
    const client = makeClient();
    const res = await getCachedReview(client, { ...ARGS, force: true }, { cache });
    const payload = JSON.parse(res.content[0].text as string);
    expect(payload).toMatchObject({ status: 'miss', reason: 'force' });
    expect(client.getPR).not.toHaveBeenCalled();
  });

  it('v2 devuelve evidence_hash en el hit', async () => {
    const cache = createReviewCache();
    const key = cacheKey({ source_hash: SOURCE_HASH });
    const e = entry(ReviewSchemaVersion.V2);
    e.evidence_hash = 'e'.repeat(64);
    cache.set(key, e);

    const res = await getCachedReview(
      makeClient(),
      { ...ARGS, schema_version: ReviewSchemaVersion.V2 },
      { cache },
    );
    const payload = JSON.parse(res.content[0].text as string);
    expect(payload.status).toBe('hit');
    expect(payload.schema_version).toBe(ReviewSchemaVersion.V2);
    expect(payload.evidence_hash).toBe('e'.repeat(64));
  });

  it('una entrada de otra versión de esquema es miss schema_version_mismatch', async () => {
    const cache = createReviewCache();
    cache.set(cacheKey({ source_hash: SOURCE_HASH }), entry(ReviewSchemaVersion.V1));
    const res = await getCachedReview(
      makeClient(),
      { ...ARGS, schema_version: ReviewSchemaVersion.V2 },
      { cache },
    );
    expect(JSON.parse(res.content[0].text as string)).toMatchObject({
      status: 'miss',
      reason: 'schema_version_mismatch',
    });
  });

  it('si la lectura del PR falla devuelve error tipado, no un miss disfrazado', async () => {
    const cache = createReviewCache();
    const client = makeClient({
      getPR: vi.fn(async () => {
        throw new Error('gitea unavailable');
      }) as never,
    });
    const res = await getCachedReview(client, ARGS, { cache });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/gitea unavailable/);
    expect(res.content[0].text).not.toMatch(/"status":\s*"miss"/);
  });

  it('un store pre-poblado indexa por head desde sus claves (review 376 F-3)', async () => {
    const key = cacheKey({ prompt_hash: '9'.repeat(64), model_id: 'preloaded' });
    const store = new Map<string, ReviewCacheEntry>([[canonicalKey(key), entry()]]);
    const cache = createReviewCache(store);

    const res = await getCachedReview(makeClient(), ARGS, { cache });
    const payload = JSON.parse(res.content[0].text as string);
    expect(payload.status).toBe('hit');
    expect(payload.rendered.body).toBe('cuerpo renderizado');
  });

  it('sin options.cache usa la caché compartida defaultReviewCache (review 376 F-4)', async () => {
    const key = cacheKey({
      owner: 'shared-owner',
      repo: 'shared-repo',
      prompt_hash: '7'.repeat(64),
      model_id: 'shared-model',
    });
    defaultReviewCache.set(key, entry());
    const res = await getCachedReview(makeClient(), { owner: key.owner, repo: key.repo, number: 7 });
    expect(JSON.parse(res.content[0].text as string).status).toBe('hit');
  });
});
