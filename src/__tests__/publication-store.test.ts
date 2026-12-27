import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDurablePublicationStore } from '../review/publication-store.js';
import { PublicationEntryState } from '../types/review.types.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tecolote-store-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('createDurablePublicationStore (F6 D1–D3)', () => {
  it('un complete sobrevive al reinicio (nueva instancia, mismo archivo)', () => {
    const filePath = join(tempDir(), 'store.json');
    const a = createDurablePublicationStore({ filePath });
    a.begin('k1');
    a.complete('k1', { review_id: 42, state: 'APPROVED' });

    const b = createDurablePublicationStore({ filePath });
    expect(b.get('k1')).toEqual({
      state: PublicationEntryState.Submitted,
      review_id: 42,
      gitea_state: 'APPROVED',
    });
  });

  it('un submitting recuperado del disco se lee como unknown con motivo de recuperación y se persiste', () => {
    const filePath = join(tempDir(), 'store.json');
    const a = createDurablePublicationStore({ filePath });
    a.begin('inflight');

    const b = createDurablePublicationStore({ filePath });
    const recovered = b.get('inflight');
    expect(recovered?.state).toBe(PublicationEntryState.Unknown);
    expect(recovered?.reason).toMatch(/recovered in-flight/i);
    expect(recovered?.review_id).toBeUndefined();

    // La recuperación quedó persistida: una tercera instancia ve unknown, no submitting.
    const c = createDurablePublicationStore({ filePath });
    expect(c.get('inflight')?.state).toBe(PublicationEntryState.Unknown);
    expect(c.get('inflight')?.reason).toMatch(/recovered in-flight/i);
  });

  it('markUnknown y markReady sobreviven al reinicio y get devuelve copia', () => {
    const filePath = join(tempDir(), 'nested', 'dir', 'store.json');
    const a = createDurablePublicationStore({ filePath });
    a.begin('u1');
    a.markUnknown('u1', 'POST failed ambiguously: timeout');
    a.markReady('r1');

    const b = createDurablePublicationStore({ filePath });
    expect(b.get('u1')).toEqual({
      state: PublicationEntryState.Unknown,
      reason: 'POST failed ambiguously: timeout',
    });
    expect(b.get('r1')).toEqual({ state: PublicationEntryState.Ready });

    const copy = b.get('u1');
    expect(copy).not.toBeUndefined();
    (copy as { state: string }).state = 'tampered';
    expect(b.get('u1')?.state).toBe(PublicationEntryState.Unknown);
  });

  it('escribe de forma atómica: el archivo siempre es JSON válido y no deja temporales', () => {
    const dir = tempDir();
    const filePath = join(dir, 'store.json');
    const store = createDurablePublicationStore({ filePath });
    for (let i = 0; i < 5; i += 1) {
      store.begin(`k${i}`);
      store.complete(`k${i}`, { review_id: i + 1 });
    }
    const names = readdirSync(dir);
    expect(names).toEqual(['store.json']);
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
      version: number;
      entries: Record<string, unknown>;
    };
    expect(parsed.version).toBe(1);
    expect(Object.keys(parsed.entries)).toHaveLength(5);
  });

  it('sin archivo previo no crea nada hasta la primera mutación', () => {
    const dir = tempDir();
    const filePath = join(dir, 'store.json');
    const store = createDurablePublicationStore({ filePath });
    expect(store.get('nope')).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('un archivo corrupto falla cerrado con ValidationError y no se toca', () => {
    const dir = tempDir();
    const filePath = join(dir, 'store.json');
    const garbage = '{ this is not json';
    writeFileSync(filePath, garbage, 'utf8');

    expect(() => createDurablePublicationStore({ filePath })).toThrow(/store file/i);
    try {
      createDurablePublicationStore({ filePath });
    } catch (error) {
      expect((error as Error).name).toBe('ValidationError');
      expect((error as Error).message).toContain(filePath);
    }
    expect(readFileSync(filePath, 'utf8')).toBe(garbage);
  });

  it('una versión desconocida del archivo falla cerrado', () => {
    const filePath = join(tempDir(), 'store.json');
    writeFileSync(filePath, JSON.stringify({ version: 2, entries: {} }), 'utf8');
    expect(() => createDurablePublicationStore({ filePath })).toThrow(/version/i);
  });

  it('una forma inesperada de entries falla cerrado', () => {
    const filePath = join(tempDir(), 'store.json');
    writeFileSync(filePath, JSON.stringify({ version: 1, entries: [] }), 'utf8');
    expect(() => createDurablePublicationStore({ filePath })).toThrow(/store file/i);
  });

  it('valida entradas al cargar (estado desconocido ⇒ fail-closed)', () => {
    const filePath = join(tempDir(), 'store.json');
    writeFileSync(
      filePath,
      JSON.stringify({ version: 1, entries: { k: { state: 'bogus' } } }),
      'utf8',
    );
    expect(() => createDurablePublicationStore({ filePath })).toThrow(/store file/i);
  });

  it('dos instancias sobre el mismo archivo no se pisan: fusionan antes de persistir (review 371 F-1)', () => {
    const filePath = join(tempDir(), 'shared.json');
    const a = createDurablePublicationStore({ filePath });
    const b = createDurablePublicationStore({ filePath });

    a.complete('k1', { review_id: 1 });
    b.begin('k2');
    b.complete('k2', { review_id: 2 });

    const fresh = createDurablePublicationStore({ filePath });
    expect(fresh.get('k1')).toMatchObject({ state: PublicationEntryState.Submitted, review_id: 1 });
    expect(fresh.get('k2')).toMatchObject({ state: PublicationEntryState.Submitted, review_id: 2 });
    // Las instancias vivas ven lo que la otra escribió.
    expect(b.get('k1')).toMatchObject({ state: PublicationEntryState.Submitted, review_id: 1 });
    expect(a.get('k2')).toMatchObject({ state: PublicationEntryState.Submitted, review_id: 2 });
  });

  it('un submitting escrito por otro proceso se lee como unknown en el proceso vivo (review 373 F-1)', () => {
    const filePath = join(tempDir(), 'shared.json');
    const b = createDurablePublicationStore({ filePath });
    const other = createDurablePublicationStore({ filePath });
    other.begin('k'); // proceso que muere entre begin y complete

    const seen = b.get('k');
    expect(seen?.state).toBe(PublicationEntryState.Unknown);
    expect(seen?.reason).toMatch(/recovered in-flight/i);
    // Y queda persistido: una instancia nueva lo ve unknown directamente.
    const fresh = createDurablePublicationStore({ filePath });
    expect(fresh.get('k')?.state).toBe(PublicationEntryState.Unknown);
  });

  it('el submitting propio sigue siendo submitting al leerlo el mismo proceso', () => {
    const filePath = join(tempDir(), 'own.json');
    const a = createDurablePublicationStore({ filePath });
    a.begin('k');
    expect(a.get('k')?.state).toBe(PublicationEntryState.Submitting);
  });
});
