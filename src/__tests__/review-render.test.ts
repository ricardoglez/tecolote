import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { renderReview } from '../review/render.js';
import { PACKAGE_VERSION } from '../version.js';
import {
  ChangedFileStatus,
  FindingCategory,
  FindingOrigin,
  ReviewSchemaVersion,
  ReviewSealAsset,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type Finding,
  type FindingV2,
  type Review,
  type ValidatedReview,
  type ValidatedReviewV2,
} from '../types/review.types.js';

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'F-1',
    severity: ReviewSeverity.Nit,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Tool,
    path: 'src/a.ts',
    start_line: 1,
    summary: 'summary',
    evidence: [],
    ...overrides,
  };
}

function validatedReview(overrides: Partial<ValidatedReview> = {}): ValidatedReview {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: 'h'.repeat(40),
    pack_hash: 'p'.repeat(64),
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment, reasons: [] },
    ...overrides,
  };
}

const SECTION_HEADERS = [
  '## Resumen',
  '## Verificación',
  '## Hallazgos',
  '## Arquitectura / system design',
  '## No revisado',
];

describe('renderReview', () => {
  it('dos renders del mismo input ⇒ body byte-idéntico e inline idénticos', () => {
    const review = validatedReview({
      findings: [
        finding({ id: 'B', severity: ReviewSeverity.Blocker, path: 'z.ts', start_line: 2 }),
        finding({ id: 'A', severity: ReviewSeverity.Important, path: 'a.ts', start_line: 1 }),
      ],
    });

    const first = renderReview(review);
    const second = renderReview(review);

    expect(first.body).toBe(second.body);
    expect(first.inline_comments).toEqual(second.inline_comments);
  });

  it('ordena findings canónicamente por (path, start_line, rule_id, id)', () => {
    const review = validatedReview({
      findings: [
        finding({ id: 'c', path: 'a.ts', start_line: 2, severity: ReviewSeverity.Blocker }),
        finding({ id: 'a', path: 'a.ts', start_line: 1, severity: ReviewSeverity.Blocker }),
        finding({ id: 'b', path: 'b.ts', start_line: 1, rule_id: 'r1', severity: ReviewSeverity.Important }),
        finding({ id: 'd', path: 'b.ts', start_line: 1, severity: ReviewSeverity.Important }),
      ],
    });

    const comments = renderReview(review).inline_comments;
    expect(comments.map((c) => c.path)).toEqual(['a.ts', 'a.ts', 'b.ts', 'b.ts']);
    expect(comments.map((c) => c.line)).toEqual([1, 2, 1, 1]);
    // b.ts:start_line 1 con rule_id '' (d) va antes que rule_id 'r1' (b).
    expect(comments[2].body).toContain('`d`');
    expect(comments[3].body).toContain('`b`');
  });

  it('inline comments sólo para blocker/important; nit sólo en el cuerpo', () => {
    const review = validatedReview({
      findings: [
        finding({ id: 'BL', severity: ReviewSeverity.Blocker, path: 'b.ts', start_line: 1 }),
        finding({ id: 'IM', severity: ReviewSeverity.Important, path: 'i.ts', start_line: 1 }),
        finding({ id: 'NI', severity: ReviewSeverity.Nit, path: 'n.ts', start_line: 1 }),
      ],
    });

    const result = renderReview(review);

    expect(result.inline_comments.map((c) => c.path)).toEqual(['b.ts', 'i.ts']);
    expect(result.inline_comments.map((c) => c.body)).toEqual([
      expect.stringContaining('`BL`'),
      expect.stringContaining('`IM`'),
    ]);
    expect(result.body).toContain('`NI`');
  });

  it('no renderiza matriz de requisitos aunque un llamador viejo pase pack/requirements como 2.º argumento', () => {
    // Regresión: con el renderer anterior (que aceptaba options con pack) este
    // caso sí pintaba la matriz, así que el test falla contra el código viejo.
    const legacyRender = renderReview as unknown as (
      review: ValidatedReview,
      options: { pack?: { specs?: { requirements?: unknown[] } } },
    ) => ReturnType<typeof renderReview>;
    const result = legacyRender(validatedReview(), {
      pack: {
        specs: {
          requirements: [
            {
              name: 'Req',
              text: 'The system SHALL do X.',
              path: 'openspec/specs/x/spec.md',
              line: 3,
              section: 'added',
            },
          ],
        },
      },
    });
    expect(result.body).not.toContain('Matriz de requisitos');
    expect(result.body).not.toContain('- **Req**');
    expect(result.body).not.toContain('The system SHALL do X.');
    for (const header of SECTION_HEADERS) {
      expect(result.body).toContain(header);
    }
  });

  it('secciones en orden fijo', () => {
    const result = renderReview(validatedReview({ findings: [finding()] }));

    let previous = -1;
    for (const header of SECTION_HEADERS) {
      const index = result.body.indexOf(header);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeGreaterThan(previous);
      previous = index;
    }
  });

  it('usa summary/verification/architecture/no_revisado provistos', () => {
    const result = renderReview(
      validatedReview({
        summary: 'Resumen personalizado',
        verification: 'Verificación personalizada',
        architecture: 'Arquitectura personalizada',
        no_revisado: ['src/legacy.ts', 'src/old.ts'],
      }),
    );

    expect(result.body).toContain('Resumen personalizado');
    expect(result.body).toContain('Verificación personalizada');
    expect(result.body).toContain('Arquitectura personalizada');
    expect(result.body).toContain('- src/legacy.ts');
    expect(result.body).toContain('- src/old.ts');
  });

  it('sin hallazgos ⇒ texto fijo "Sin hallazgos."', () => {
    const result = renderReview(validatedReview());
    expect(result.body).toContain('Sin hallazgos.');
  });

  it('renderiza impact/fix cuando vienen', () => {
    const result = renderReview(
      validatedReview({
        findings: [finding({ impact: 'rompe el build', fix: 'quitar el any' })],
      }),
    );
    expect(result.body).toContain('Impacto: rompe el build');
    expect(result.body).toContain('Fix: quitar el any');
  });

  it('acepta un Review de entrada (verdict con reasons opcional)', () => {
    const review: Review = {
      schema_version: ReviewSchemaVersion.V1,
      head_sha: 'h'.repeat(40),
      pack_hash: 'p'.repeat(64),
      findings: [finding()],
      verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
    };
    const result = renderReview(review);
    expect(result.body).toContain('## Resumen');
    expect(result.body).toContain('looks_good');
  });

  it('usa "Veredicto" (no "Verdicto") en el resumen por defecto', () => {
    const body = renderReview(validatedReview()).body;
    expect(body).toContain('Veredicto:');
    expect(body).not.toContain('Verdicto');
  });

  it('cierra el cuerpo con el sello de estado correspondiente al veredicto', () => {
    const headSha = 'h'.repeat(40);
    const cases = [
      {
        value: VerdictValue.LooksGood,
        event: VerdictEvent.Comment,
        asset: ReviewSealAsset.LooksGood,
        alt: 'tecolote review: looks_good — sin hallazgos',
      },
      {
        value: VerdictValue.LooksGoodWithNotes,
        event: VerdictEvent.Comment,
        asset: ReviewSealAsset.LooksGoodWithNotes,
        alt: 'tecolote review: looks_good_with_notes — con notas',
      },
      {
        value: VerdictValue.ChangesRequired,
        event: VerdictEvent.RequestChanges,
        asset: ReviewSealAsset.ChangesRequired,
        alt: 'tecolote review: changes_required — requiere cambios',
      },
    ];

    for (const item of cases) {
      const result = renderReview(
        validatedReview({
          head_sha: headSha,
          verdict: { value: item.value, event: item.event, reasons: [] },
        }),
      );
      const expectedSeal = `---\n\n![${item.alt} — commit ${headSha}](https://raw.githubusercontent.com/ricardoglez/tecolote/v${PACKAGE_VERSION}/assets/${item.asset})\n`;

      expect(result.body.endsWith(expectedSeal)).toBe(true);
      expect(result.body.indexOf('---\n\n![')).toBeGreaterThan(result.body.indexOf('## No revisado'));
    }
  });

  it('el alt del sello incluye el commit que se está revisando (head_sha)', () => {
    const headSha = 'a3f9c2'.repeat(6) + 'beef';
    const body = renderReview(validatedReview({ head_sha: headSha })).body;

    expect(body).toContain(`![tecolote review: looks_good — sin hallazgos — commit ${headSha}]`);
  });

  it('permite sobrescribir la base de los sellos con la opción sealBaseUrl (barras finales normalizadas)', () => {
    const body = renderReview(validatedReview(), {
      sealBaseUrl: 'https://gitea.example.com/octo/tecolote/raw/tag/v0.2.0/assets///',
    }).body;

    expect(body).toContain(
      `![tecolote review: looks_good — sin hallazgos — commit ${'h'.repeat(40)}](https://gitea.example.com/octo/tecolote/raw/tag/v0.2.0/assets/seal-looks-good.svg)\n`,
    );
    expect(body).not.toContain('raw.githubusercontent.com');
  });

  it('el renderer es puro: TECOLOTE_SEAL_BASE_URL no cambia la salida si no se pasa como opción', () => {
    const previous = process.env.TECOLOTE_SEAL_BASE_URL;
    try {
      process.env.TECOLOTE_SEAL_BASE_URL = 'https://example.invalid/assets';
      const body = renderReview(validatedReview()).body;
      const expectedBase = `https://raw.githubusercontent.com/ricardoglez/tecolote/v${PACKAGE_VERSION}/assets`;
      expect(body).toContain(`${expectedBase}/seal-looks-good.svg`);
      expect(body).not.toContain('example.invalid');
    } finally {
      if (previous === undefined) {
        delete process.env.TECOLOTE_SEAL_BASE_URL;
      } else {
        process.env.TECOLOTE_SEAL_BASE_URL = previous;
      }
    }
  });

  it('cada sello referenciado por el renderer existe en assets/ con logo y tono propio', () => {
    const seals = new Map<ReviewSealAsset, string>([
      [ReviewSealAsset.LooksGood, '#0C4129'],
      [ReviewSealAsset.LooksGoodWithNotes, '#0E2B4A'],
      [ReviewSealAsset.ChangesRequired, '#431417'],
    ]);

    for (const [file, background] of seals) {
      const assetUrl = new URL(`../../assets/${file}`, import.meta.url);
      expect(existsSync(assetUrl)).toBe(true);
      const svg = readFileSync(assetUrl, 'utf8');
      expect(svg).toContain('aria-label="tecolote review seal:');
      expect(svg).toContain(`fill="${background}"`);
      expect(svg).toContain('#E4C9FF');
      expect(svg).toContain('<path');
    }
  });
});

describe('renderReview — inline agrupado v2 (tarea 1.6)', () => {
  const v1GoldenReview = (): ValidatedReview =>
    validatedReview({
      findings: [
        finding({
          id: 'B-1',
          severity: ReviewSeverity.Blocker,
          path: 'src/a.ts',
          start_line: 10,
          summary: 'uno',
          impact: 'i1',
          fix: 'x1',
        }),
        finding({
          id: 'B-2',
          severity: ReviewSeverity.Blocker,
          path: 'src/a.ts',
          start_line: 10,
          summary: 'dos',
        }),
        finding({
          id: 'I-1',
          severity: ReviewSeverity.Important,
          path: 'src/a.ts',
          start_line: 10,
          summary: 'tres',
        }),
        finding({
          id: 'N-1',
          severity: ReviewSeverity.Nit,
          path: 'src/b.ts',
          start_line: 5,
          summary: 'cuatro',
        }),
      ],
      verdict: {
        value: VerdictValue.ChangesRequired,
        event: VerdictEvent.RequestChanges,
        reasons: [],
      },
    });

  const V1_GOLDEN_BODY = [
    '## Resumen',
    'Veredicto: changes_required (request_changes). 2 blocker, 1 important, 1 nit.',
    '',
    '## Verificación',
    '4 hallazgos, 0 evidencias.',
    '',
    '## Hallazgos',
    '- **blocker** `B-1` — `src/a.ts:10`',
    '  uno',
    '  Impacto: i1',
    '  Fix: x1',
    '- **blocker** `B-2` — `src/a.ts:10`',
    '  dos',
    '- **important** `I-1` — `src/a.ts:10`',
    '  tres',
    '- **nit** `N-1` — `src/b.ts:5`',
    '  cuatro',
    '',
    '## Arquitectura / system design',
    'Sin observaciones de arquitectura.',
    '',
    '## No revisado',
    'Sin elementos sin revisar.',
    '',
    '---',
    '',
    `![tecolote review: changes_required — requiere cambios — commit ${'h'.repeat(40)}](https://raw.githubusercontent.com/ricardoglez/tecolote/v${PACKAGE_VERSION}/assets/seal-changes-required.svg)`,
    '',
  ].join('\n');

  const V1_GOLDEN_INLINE = [
    { path: 'src/a.ts', line: 10, body: '**blocker** `B-1`: uno\nImpacto: i1\nFix: x1' },
    { path: 'src/a.ts', line: 10, body: '**blocker** `B-2`: dos' },
    { path: 'src/a.ts', line: 10, body: '**important** `I-1`: tres' },
  ];

  function findingV2(overrides: Partial<FindingV2> = {}): FindingV2 {
    return {
      id: 'V-1',
      severity: ReviewSeverity.Blocker,
      category: FindingCategory.Correctness,
      origin: FindingOrigin.Agent,
      path: 'src/a.ts',
      start_line: 10,
      summary: 'summary',
      evidence: [],
      ...overrides,
    };
  }

  function validatedReviewV2(overrides: Partial<ValidatedReviewV2> = {}): ValidatedReviewV2 {
    return {
      schema_version: ReviewSchemaVersion.V2,
      head_sha: 'h'.repeat(40),
      source_hash: 's'.repeat(64),
      evidence_hash: 'e'.repeat(64),
      findings: [],
      verdict: {
        value: VerdictValue.ChangesRequired,
        event: VerdictEvent.RequestChanges,
        reasons: [],
      },
      ...overrides,
    };
  }

  it('v1 byte-idéntico al golden actual: dos blockers en la misma (path, line) siguen siendo dos inline', () => {
    const result = renderReview(v1GoldenReview());

    expect(result.body).toBe(V1_GOLDEN_BODY);
    expect(result.inline_comments).toEqual(V1_GOLDEN_INLINE);
    expect(result.inline_comments).toHaveLength(3);
    expect(result.inline_comments.every((c) => !('side' in c))).toBe(true);
  });

  it('dos blockers v2 en la misma (path, side, start_line) ⇒ UN inline con ambos cuerpos en orden canónico', () => {
    const review = validatedReviewV2({
      findings: [
        findingV2({ id: 'B-2', summary: 'dos', start_line: 10 }),
        findingV2({ id: 'B-1', summary: 'uno', start_line: 10 }),
      ],
    });

    const result = renderReview(review);

    expect(result.inline_comments).toHaveLength(1);
    const comment = result.inline_comments[0];
    expect(comment.path).toBe('src/a.ts');
    expect(comment.line).toBe(10);
    expect(comment.side).toBe('new');
    expect(comment.body).toContain('`B-1`');
    expect(comment.body).toContain('`B-2`');
    // Orden canónico por id: B-1 antes que B-2.
    expect(comment.body.indexOf('`B-1`')).toBeLessThan(comment.body.indexOf('`B-2`'));
    // El cuerpo Markdown conserva los dos hallazgos por separado.
    expect(result.body).toContain('- **blocker** `B-1`');
    expect(result.body).toContain('- **blocker** `B-2`');
  });

  it('old y new en la misma (path, line) no colisionan: dos inline separados', () => {
    const newEvidence = {
      path: 'src/a.ts',
      side: 'new' as const,
      line: 10,
      quote: 'q',
      content_sha256: 'x',
    };
    const oldEvidence = {
      path: 'src/a.ts',
      side: 'old' as const,
      line: 10,
      quote: 'q',
      content_sha256: 'x',
    };
    const review = validatedReviewV2({
      findings: [
        findingV2({ id: 'NEW-1', summary: 'lado nuevo', evidence: [newEvidence] }),
        findingV2({ id: 'OLD-1', summary: 'lado viejo', evidence: [oldEvidence] }),
      ],
    });

    const result = renderReview(review);

    expect(result.inline_comments).toHaveLength(2);
    const bySide = new Map(result.inline_comments.map((c) => [c.side, c]));
    expect(bySide.get('new')?.body).toContain('`NEW-1`');
    expect(bySide.get('new')?.body).not.toContain('`OLD-1`');
    expect(bySide.get('old')?.body).toContain('`OLD-1`');
    expect(bySide.get('old')?.body).not.toContain('`NEW-1`');
  });

  it('v2: blockers/important en líneas o paths distintos siguen separados; nit no genera inline', () => {
    const review = validatedReviewV2({
      findings: [
        findingV2({ id: 'B-1', start_line: 10 }),
        findingV2({ id: 'B-2', start_line: 11 }),
        findingV2({ id: 'B-3', path: 'src/z.ts', start_line: 10 }),
        findingV2({ id: 'I-1', severity: ReviewSeverity.Important, start_line: 10 }),
        findingV2({ id: 'N-1', severity: ReviewSeverity.Nit, start_line: 10 }),
      ],
    });

    const result = renderReview(review);

    expect(result.inline_comments.map((c) => `${c.path}:${c.line}`)).toEqual([
      'src/a.ts:10',
      'src/a.ts:11',
      'src/z.ts:10',
    ]);
    expect(result.inline_comments[0].body).toContain('`B-1`');
    expect(result.inline_comments[0].body).toContain('`I-1`');
    expect(result.inline_comments[0].body).not.toContain('`N-1`');
  });

  it('v2: la regla (5) filtra antes de agrupar (un grupo fuera del diff no genera inline)', () => {
    const review = validatedReviewV2({
      findings: [
        findingV2({ id: 'B-1', start_line: 10 }),
        findingV2({ id: 'B-2', start_line: 10 }),
      ],
    });

    const result = renderReview(review, {
      changedFiles: [
        {
          path: 'src/a.ts',
          status: ChangedFileStatus.Modified,
          additions: 1,
          deletions: 0,
          language: 'ts',
          binary: false,
          hunks: [],
          changed_line_ranges: { new: [{ start: 1, end: 2 }], old: [] },
        },
      ],
    });

    expect(result.inline_comments).toEqual([]);
    expect(result.body).toContain('`B-1`');
    expect(result.body).toContain('`B-2`');
  });
});
