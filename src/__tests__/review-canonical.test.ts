import { describe, it, expect } from 'vitest';
import { canonicalJson, computePackHash } from '../review/canonical.js';

describe('canonicalJson', () => {
  it('ordena las claves de objeto recursivamente', () => {
    const value = { b: 1, a: { d: 4, c: 3 } };
    expect(canonicalJson(value)).toBe('{"a":{"c":3,"d":4},"b":1}');
  });

  it('conserva el orden de los arrays', () => {
    const value = { list: [3, 1, 2] };
    expect(canonicalJson(value)).toBe('{"list":[3,1,2]}');
  });

  it('es byte-idéntica para objetos con distinto orden de inserción', () => {
    const a = { z: 1, a: 2, nested: { y: 3, x: 4 } };
    const b = { nested: { x: 4, y: 3 }, a: 2, z: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });
});

describe('computePackHash', () => {
  it('devuelve un hex SHA-256 de 64 caracteres', () => {
    const hash = computePackHash({ a: 1 });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('no depende del orden de claves del input', () => {
    expect(computePackHash({ a: 1, b: 2 })).toBe(computePackHash({ b: 2, a: 1 }));
  });

  it('cambia cuando cambia el contenido', () => {
    expect(computePackHash({ a: 1 })).not.toBe(computePackHash({ a: 2 }));
  });
});
