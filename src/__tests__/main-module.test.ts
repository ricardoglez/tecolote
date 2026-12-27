import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMainModule } from '../main-module.js';

describe('isMainModule', () => {
  it('detecta la ejecución directa del archivo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-main-'));
    try {
      const real = join(dir, 'entry.js');
      writeFileSync(real, '');
      expect(isMainModule(real, pathToFileURL(real).href)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reconoce el binario instalado a través de un symlink (bin de npm/pnpm)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-main-'));
    try {
      const real = join(dir, 'entry.js');
      const link = join(dir, 'bin-tecolote');
      writeFileSync(real, '');
      symlinkSync(real, link);
      expect(isMainModule(link, pathToFileURL(real).href)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('acepta moduleUrl sobre el symlink (--preserve-symlinks-main)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-main-'));
    try {
      const real = join(dir, 'entry.js');
      const link = join(dir, 'bin-tecolote');
      writeFileSync(real, '');
      symlinkSync(real, link);
      expect(isMainModule(link, pathToFileURL(link).href)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('es falso cuando el archivo se importa desde otro módulo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tecolote-main-'));
    try {
      const real = join(dir, 'entry.js');
      writeFileSync(real, '');
      expect(isMainModule(real, pathToFileURL(join(dir, 'other.js')).href)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('es falso sin process.argv[1]', () => {
    expect(isMainModule(undefined, 'file:///x.js')).toBe(false);
  });
});
