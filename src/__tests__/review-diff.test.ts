import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff, detectLanguage } from '../review/diff.js';
import { ChangedFileStatus } from '../types/review.types.js';

describe('detectLanguage', () => {
  it('detecta lenguajes conocidos por extensión', () => {
    expect(detectLanguage('src/foo.ts')).toBe('typescript');
    expect(detectLanguage('src/foo.jsx')).toBe('javascript');
    expect(detectLanguage('config/deep/path.yaml')).toBe('yaml');
    expect(detectLanguage('README.md')).toBe('markdown');
    expect(detectLanguage('main.py')).toBe('python');
  });

  it('devuelve null para extensiones desconocidas o sin extensión', () => {
    expect(detectLanguage('src/foo.xyz')).toBeNull();
    expect(detectLanguage('Dockerfile')).toBe('dockerfile');
    expect(detectLanguage('LICENSE')).toBeNull();
  });
});

describe('parseUnifiedDiff', () => {
  it('devuelve [] para un diff vacío', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  it('parsea un archivo agregado con líneas nuevas', () => {
    const diff = [
      'diff --git a/src/foo.ts b/src/foo.ts',
      'new file mode 100644',
      'index 0000000..abc1234',
      '--- /dev/null',
      '+++ b/src/foo.ts',
      '@@ -0,0 +1,3 @@',
      '+line1',
      '+line2',
      '+line3',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.path).toBe('src/foo.ts');
    expect(file.status).toBe(ChangedFileStatus.Added);
    expect(file.additions).toBe(3);
    expect(file.deletions).toBe(0);
    expect(file.language).toBe('typescript');
    expect(file.binary).toBe(false);
    expect(file.hunks).toHaveLength(1);
    expect(file.hunks[0]).toEqual({
      old_start: 0,
      old_lines: 0,
      new_start: 1,
      new_lines: 3,
      changed_line_ranges: { new: [{ start: 1, end: 3 }], old: [] },
    });
    expect(file.changed_line_ranges).toEqual({ new: [{ start: 1, end: 3 }], old: [] });
  });

  it('parsea un archivo modificado con rangos nuevos y viejos', () => {
    const diff = [
      'diff --git a/src/foo.ts b/src/foo.ts',
      'index abc1234..def5678 100644',
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -1,4 +1,5 @@',
      ' context1',
      '-old line',
      '+new line',
      '+added line',
      ' context2',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.status).toBe(ChangedFileStatus.Modified);
    expect(file.additions).toBe(2);
    expect(file.deletions).toBe(1);
    expect(file.hunks[0].changed_line_ranges).toEqual({
      new: [{ start: 2, end: 3 }],
      old: [{ start: 2, end: 2 }],
    });
    expect(file.changed_line_ranges).toEqual({
      new: [{ start: 2, end: 3 }],
      old: [{ start: 2, end: 2 }],
    });
  });

  it('parsea un archivo borrado manteniendo los números del lado viejo', () => {
    const diff = [
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      'index abc1234..0000000',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
      '-line1',
      '-line2',
      '-line3',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.path).toBe('src/old.ts');
    expect(file.status).toBe(ChangedFileStatus.Deleted);
    expect(file.additions).toBe(0);
    expect(file.deletions).toBe(3);
    expect(file.changed_line_ranges).toEqual({ new: [], old: [{ start: 1, end: 3 }] });
  });

  it('parsea un renombrado puro sin hunks', () => {
    const diff = [
      'diff --git a/src/old.ts b/src/new.ts',
      'similarity index 100%',
      'rename from src/old.ts',
      'rename to src/new.ts',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.path).toBe('src/new.ts');
    expect(file.status).toBe(ChangedFileStatus.Renamed);
    expect(file.hunks).toEqual([]);
    expect(file.additions).toBe(0);
    expect(file.deletions).toBe(0);
  });

  it('marca archivos binarios (Binary files ... differ) sin hunks inventados', () => {
    const diff = [
      'diff --git a/logo.png b/logo.png',
      'new file mode 100644',
      'index 0000000..e69de29',
      'Binary files /dev/null and b/logo.png differ',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.path).toBe('logo.png');
    expect(file.binary).toBe(true);
    expect(file.hunks).toEqual([]);
    expect(file.changed_line_ranges).toEqual({ new: [], old: [] });
  });

  it('marca archivos binarios (GIT binary patch) sin hunks', () => {
    const diff = [
      'diff --git a/asset.bin b/asset.bin',
      'index abc..def',
      'GIT binary patch',
      'literal 12',
      'zcmV;0000x',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.path).toBe('asset.bin');
    expect(file.binary).toBe(true);
    expect(file.hunks).toEqual([]);
    expect(file.additions).toBe(0);
    expect(file.deletions).toBe(0);
  });

  it('soporta hunk headers sin longitudes (@@ -1 +1 @@ ⇒ lines=1)', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-one',
      '+uno',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.hunks[0]).toMatchObject({
      old_start: 1,
      old_lines: 1,
      new_start: 1,
      new_lines: 1,
    });
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
    expect(file.changed_line_ranges).toEqual({
      new: [{ start: 1, end: 1 }],
      old: [{ start: 1, end: 1 }],
    });
  });

  it('agrupa líneas cambiadas contiguas y separa huecos', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,6 +1,6 @@',
      ' ctx',
      '+a',
      ' ctx',
      ' ctx',
      '+b',
      '+c',
      ' ctx',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    // Líneas nuevas cambiadas: 2 y 5,6 → dos rangos contiguos.
    expect(file.changed_line_ranges.new).toEqual([
      { start: 2, end: 2 },
      { start: 5, end: 6 },
    ]);
  });

  it('parsea varios archivos en un mismo diff', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/a.txt',
      '@@ -0,0 +1 @@',
      '+a',
      'diff --git a/b.txt b/b.txt',
      'deleted file mode 100644',
      '--- a/b.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-b',
    ].join('\n');

    const files = parseUnifiedDiff(diff);

    expect(files).toHaveLength(2);
    expect(files[0].path).toBe('a.txt');
    expect(files[0].status).toBe(ChangedFileStatus.Added);
    expect(files[1].path).toBe('b.txt');
    expect(files[1].status).toBe(ChangedFileStatus.Deleted);
  });

  it('no confunde líneas +++/--- del cuerpo del hunk con cabeceras de archivo', () => {
    const diff = [
      'diff --git a/src/foo.ts b/src/foo.ts',
      'index abc1234..def5678 100644',
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -1,2 +1,2 @@',
      ' context',
      '---removed',
      '+++increment',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
    expect(file.hunks[0].changed_line_ranges).toEqual({
      new: [{ start: 2, end: 2 }],
      old: [{ start: 2, end: 2 }],
    });
    expect(file.changed_line_ranges).toEqual({
      new: [{ start: 2, end: 2 }],
      old: [{ start: 2, end: 2 }],
    });
  });

  it('desentrecomilla paths git C-quoted en ---/+++ y diff --git', () => {
    const diff = [
      'diff --git "a/a\\303\\251.txt" "b/a\\303\\251.txt"',
      'index abc1234..def5678 100644',
      '--- "a/a\\303\\251.txt"',
      '+++ "b/a\\303\\251.txt"',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');

    const [file] = parseUnifiedDiff(diff);

    expect(file.path).toBe('aé.txt');
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
  });
});
