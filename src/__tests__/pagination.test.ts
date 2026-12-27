import { describe, it, expect } from 'vitest';
import { encode, decode } from '../pagination.js';

describe('pagination cursors', () => {
  it('encode returns a non-empty base64 string', () => {
    const cursor = encode(1, 30);
    expect(typeof cursor).toBe('string');
    expect(cursor.length).toBeGreaterThan(0);
    expect(Buffer.from(cursor, 'base64').toString('utf8')).toBeTruthy();
  });

  it('decode returns page and limit from a cursor', () => {
    const cursor = encode(3, 50);
    expect(decode(cursor)).toEqual({ page: 3, limit: 50 });
  });

  it('decode(encode(1, 30)) returns page 1 and limit 30', () => {
    const cursor = encode(1, 30);
    expect(decode(cursor)).toEqual({ page: 1, limit: 30 });
  });

  it('decode(""} falls back to page 1 limit 30', () => {
    expect(decode('')).toEqual({ page: 1, limit: 30 });
  });

  it('decode("invalid!") falls back gracefully to page 1 limit 30', () => {
    expect(decode('invalid!')).toEqual({ page: 1, limit: 30 });
  });

  it('rechaza limit fuera de rango (cursor fabricado) y vuelve a los defaults', () => {
    expect(decode(encode(1, 50))).toEqual({ page: 1, limit: 50 });
    expect(decode(encode(1, 51))).toEqual({ page: 1, limit: 30 });
    expect(decode(encode(1, 100))).toEqual({ page: 1, limit: 30 });
    expect(decode(encode(1, 101))).toEqual({ page: 1, limit: 30 });
    expect(decode(encode(1, 1e12))).toEqual({ page: 1, limit: 30 });
  });

  it('rechaza page fuera de rango o no entera y vuelve a los defaults', () => {
    expect(decode(encode(10_000, 30))).toEqual({ page: 10_000, limit: 30 });
    expect(decode(encode(10_001, 30))).toEqual({ page: 1, limit: 30 });
    expect(decode(encode(1.5, 30))).toEqual({ page: 1, limit: 30 });
    expect(decode(encode(-1, 30))).toEqual({ page: 1, limit: 30 });
  });

  it('rechaza un cursor fabricado con page/limit de tipo incorrecto', () => {
    const conStrings = Buffer.from(JSON.stringify({ page: '2', limit: 30 }), 'utf8').toString('base64');
    const conNull = Buffer.from(JSON.stringify({ page: null, limit: 30 }), 'utf8').toString('base64');
    expect(decode(conStrings)).toEqual({ page: 1, limit: 30 });
    expect(decode(conNull)).toEqual({ page: 1, limit: 30 });
  });
});
