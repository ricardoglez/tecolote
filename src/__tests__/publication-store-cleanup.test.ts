import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ failNextRename: false, snapshots: [] as string[] }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: vi.fn((from: string, to: string) => {
      state.snapshots.push(actual.readFileSync(from, 'utf8'));
      if (state.failNextRename) {
        state.failNextRename = false;
        throw new Error('simulated rename failure (EXDEV)');
      }
      return actual.renameSync(from, to);
    }),
  };
});

const { createDurablePublicationStore } = await import('../review/publication-store.js');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('createDurablePublicationStore: limpieza del temporal (review 371 F-2)', () => {
  it('si renameSync falla, no deja un .tmp-* huérfano y el archivo previo queda intacto', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-store-fail-'));
    dirs.push(dir);
    const filePath = join(dir, 'store.json');
    const store = createDurablePublicationStore({ filePath });
    store.complete('k1', { review_id: 1 });

    state.failNextRename = true;
    expect(() => store.begin('k2')).toThrow(/simulated rename failure/);

    expect(readdirSync(dir)).toEqual(['store.json']);
    const fresh = createDurablePublicationStore({ filePath });
    expect(fresh.get('k2')).toBeUndefined();
    expect(fresh.get('k1')).toMatchObject({ state: 'submitted', review_id: 1 });
  });

  it('complete es una sola escritura: nunca pasa por unknown una entrada que este proceso cierra (review 374 F-1)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-store-tx-'));
    dirs.push(dir);
    const filePath = join(dir, 'store.json');
    state.snapshots.length = 0;
    const store = createDurablePublicationStore({ filePath });
    store.begin('k');
    const afterBegin = state.snapshots.length;
    store.complete('k', { review_id: 7 });

    const snapshots = state.snapshots.slice(afterBegin).map(
      (text) => (JSON.parse(text) as { entries: Record<string, { state: string }> }).entries.k?.state,
    );
    expect(snapshots).toEqual(['submitted']);
    expect(state.snapshots.length - afterBegin).toBe(1);
    expect(store.get('k')).toMatchObject({ state: 'submitted', review_id: 7 });
  });
});
