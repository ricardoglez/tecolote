import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderReview } from '../review/render.js';
import { validateReview } from '../review/validate.js';
import {
  ChangedFileStatus,
  DiagnosticSeverity,
  FindingCategory,
  FindingOrigin,
  ReviewSchemaVersion,
  ReviewSeverity,
  VerdictEvent,
  VerdictValue,
  type ChangedFile,
  type Diagnostic,
  type Evidence,
  type EvidenceV2,
  type Finding,
  type FindingV2,
  type Review,
  type ReviewV2,
  type ReviewValidationOptions,
} from '../types/review.types.js';

const execFileAsync = promisify(execFile);

/** Corre git en `cwd` (sin configuración de sistema, para tests aislados). */
function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }) as Promise<{ stdout: string; stderr: string }>;
}

const FILE_CONTENT = 'export const x = 1;\nexport const y = 2;\n';

let headDir: string;
let fileHash: string;
let options: ReviewValidationOptions;

beforeAll(async () => {
  headDir = await mkdtemp(join(tmpdir(), 'tecolote-validate-'));
  await mkdir(join(headDir, 'src'), { recursive: true });
  await writeFile(join(headDir, 'src', 'app.ts'), FILE_CONTENT, 'utf8');
  fileHash = createHash('sha256').update(FILE_CONTENT).digest('hex');
  options = { headDir, author: 'octo', publisher: 'tecolote-review' };
});

afterAll(async () => {
  await rm(headDir, { recursive: true, force: true });
});

function validEvidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    path: 'src/app.ts',
    line: 1,
    quote: 'export const x = 1;',
    content_sha256: fileHash,
    ...overrides,
  };
}

function validFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'F-1',
    severity: ReviewSeverity.Nit,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Tool,
    path: 'src/app.ts',
    start_line: 1,
    summary: 'summary',
    evidence: [],
    ...overrides,
  };
}

function validReview(overrides: Partial<Review> = {}): Review {
  return {
    schema_version: ReviewSchemaVersion.V1,
    head_sha: 'h'.repeat(40),
    pack_hash: 'p'.repeat(64),
    findings: [],
    verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
    ...overrides,
  };
}

function issueError(report: Awaited<ReturnType<typeof validateReview>>, substring: string) {
  return report.errors.find((e) => `${e.field}: ${e.message}`.includes(substring));
}

describe('validateReview (schema)', () => {
  it('review vacío válido ⇒ valid, verdict looks_good, event comment', async () => {
    const report = await validateReview(validReview(), options);

    expect(report.valid).toBe(true);
    expect(report.review).not.toBeNull();
    expect(report.verdict).toEqual({
      value: VerdictValue.LooksGood,
      event: VerdictEvent.Comment,
      reasons: [],
    });
    expect(report.event).toBe(VerdictEvent.Comment);
    expect(report.errors).toEqual([]);
  });

  it('pack_hash faltante ⇒ invalid nombrando pack_hash', async () => {
    const input = validReview();
    delete (input as Partial<Review>).pack_hash;

    const report = await validateReview(input, options);

    expect(report.valid).toBe(false);
    expect(report.review).toBeNull();
    expect(issueError(report, 'pack_hash')).toBeDefined();
  });

  it('verdict faltante ⇒ invalid nombrando verdict', async () => {
    const input = validReview();
    delete (input as Partial<Review>).verdict;

    const report = await validateReview(input, options);

    expect(report.valid).toBe(false);
    expect(issueError(report, 'verdict')).toBeDefined();
  });

  it('schema_version "99" ⇒ invalid nombrando schema_version', async () => {
    const report = await validateReview(
      validReview({ schema_version: '99' as unknown as ReviewSchemaVersion }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(report.review).toBeNull();
    const error = issueError(report, 'schema_version');
    expect(error).toBeDefined();
    expect(error?.message).toContain('99');
  });

  it('verdict event approve ⇒ invalid nombrando event', async () => {
    const report = await validateReview(
      validReview({ verdict: { value: VerdictValue.LooksGood, event: 'approve' as never } }),
      options,
    );

    expect(report.valid).toBe(false);
    const error = issueError(report, 'event');
    expect(error).toBeDefined();
  });
});

describe('validateReview (findings)', () => {
  it('severity inválida ⇒ invalid nombrando finding id y severity', async () => {
    const report = await validateReview(
      validReview({ findings: [validFinding({ severity: 'critical' as never })] }),
      options,
    );

    expect(report.valid).toBe(false);
    const error = issueError(report, 'F-1');
    expect(error).toBeDefined();
    expect(error?.finding_id).toBe('F-1');
    expect(`${error?.field}: ${error?.message}`).toContain('severity');
  });

  it('origin inválido ⇒ invalid nombrando origin', async () => {
    const report = await validateReview(
      validReview({ findings: [validFinding({ origin: 'llm' as never })] }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(`${issueError(report, 'F-1')?.field}: ${issueError(report, 'F-1')?.message}`).toContain(
      'origin',
    );
  });

  it('category inválida ⇒ invalid nombrando category', async () => {
    const report = await validateReview(
      validReview({ findings: [validFinding({ category: 'nope' as never })] }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(`${issueError(report, 'F-1')?.field}: ${issueError(report, 'F-1')?.message}`).toContain(
      'category',
    );
  });

  it('summary vacío ⇒ invalid nombrando summary', async () => {
    const report = await validateReview(
      validReview({ findings: [validFinding({ summary: '' })] }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(`${issueError(report, 'F-1')?.field}: ${issueError(report, 'F-1')?.message}`).toContain(
      'summary',
    );
  });

  it('path vacío ⇒ invalid nombrando path', async () => {
    const report = await validateReview(
      validReview({ findings: [validFinding({ path: '' })] }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(`${issueError(report, 'F-1')?.field}: ${issueError(report, 'F-1')?.message}`).toContain(
      'path',
    );
  });

  it('start_line 0 ⇒ invalid nombrando start_line', async () => {
    const report = await validateReview(
      validReview({ findings: [validFinding({ start_line: 0 })] }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(`${issueError(report, 'F-1')?.field}: ${issueError(report, 'F-1')?.message}`).toContain(
      'start_line',
    );
  });

  it('id duplicado ⇒ invalid nombrando el id', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ id: 'DUP' }), validFinding({ id: 'DUP' })],
      }),
      options,
    );

    expect(report.valid).toBe(false);
    const error = report.errors.find((e) => e.message.includes('DUP'));
    expect(error).toBeDefined();
    expect(error?.finding_id).toBe('DUP');
  });
});

describe('validateReview (evidencia contra el head)', () => {
  it('evidencia válida ⇒ valid true y reason null', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence()] })],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.evidence).toHaveLength(1);
    expect(report.evidence[0].valid).toBe(true);
    expect(report.evidence[0].reason).toBeNull();
  });

  it('acepta prefijo sha256: y mayúsculas en content_sha256', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            evidence: [validEvidence({ content_sha256: `sha256:${fileHash.toUpperCase()}` })],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.evidence[0].valid).toBe(true);
  });

  it('línea fuera de bounds ⇒ line-bounds', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ line: 3 })] })],
      }),
      options,
    );

    expect(report.valid).toBe(true); // nit: la evidencia inválida no invalida la review
    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('line-bounds');
  });

  it('end_line fuera de bounds ⇒ line-bounds', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ line: 1, end_line: 5 })] })],
      }),
      options,
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('line-bounds');
  });

  it('quote mismatch ⇒ quote mismatch', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ quote: 'totally wrong' })] })],
      }),
      options,
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('quote mismatch');
  });

  it('hash mismatch ⇒ hash mismatch', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ content_sha256: 'deadbeef' })] })],
      }),
      options,
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('hash mismatch');
  });

  it('path inexistente ⇒ missing-path', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ path: 'src/missing.ts' })] })],
      }),
      options,
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('missing-path');
  });

  it('path traversal ⇒ invalid-path', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ path: '../../etc/passwd' })] })],
      }),
      options,
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('invalid-path');
  });

  it('path absoluto ⇒ invalid-path', async () => {
    const report = await validateReview(
      validReview({
        findings: [validFinding({ evidence: [validEvidence({ path: '/etc/passwd' })] })],
      }),
      options,
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('invalid-path');
  });
});

describe('validateReview (downgrade de blocker agent)', () => {
  it('agent blocker con evidencia vacía ⇒ downgrade a important', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'A-1',
            origin: FindingOrigin.Agent,
            severity: ReviewSeverity.Blocker,
            evidence: [],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Important);
    expect(report.downgrades).toEqual([
      {
        finding_id: 'A-1',
        from: ReviewSeverity.Blocker,
        to: ReviewSeverity.Important,
        reason: expect.stringContaining('downgraded'),
      },
    ]);
    expect(report.verdict?.value).toBe(VerdictValue.LooksGoodWithNotes);
  });

  it('agent blocker con toda evidencia inválida ⇒ downgrade a important', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'A-2',
            origin: FindingOrigin.Agent,
            severity: ReviewSeverity.Blocker,
            evidence: [validEvidence({ quote: 'wrong quote' })],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Important);
    expect(report.downgrades).toHaveLength(1);
  });

  it('agent blocker con al menos una evidencia válida ⇒ sigue blocker', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'A-3',
            origin: FindingOrigin.Agent,
            severity: ReviewSeverity.Blocker,
            evidence: [validEvidence()],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Blocker);
    expect(report.downgrades).toEqual([]);
    expect(report.verdict?.value).toBe(VerdictValue.ChangesRequired);
  });
});

describe('validateReview (blockers tool-backed)', () => {
  it('tool blocker sin rule_id ⇒ invalid nombrando rule_id', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'T-1',
            origin: FindingOrigin.Tool,
            severity: ReviewSeverity.Blocker,
            evidence: [validEvidence()],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(report.review).toBeNull();
    const error = report.errors.find((e) => e.message.includes('rule_id'));
    expect(error).toBeDefined();
    expect(error?.finding_id).toBe('T-1');
  });

  it('tool blocker sin evidencia ⇒ invalid nombrando evidence', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'T-2',
            origin: FindingOrigin.Tool,
            severity: ReviewSeverity.Blocker,
            rule_id: 'rule-x',
            evidence: [],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(false);
    const error = report.errors.find((e) => e.message.includes('evidence'));
    expect(error).toBeDefined();
    expect(error?.finding_id).toBe('T-2');
  });

  it('tool blocker con evidencia inválida ⇒ invalid nombrando evidence', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'T-3',
            origin: FindingOrigin.Tool,
            severity: ReviewSeverity.Blocker,
            rule_id: 'rule-x',
            evidence: [validEvidence({ quote: 'wrong quote' })],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(report.errors.some((e) => e.message.includes('evidence'))).toBe(true);
  });

  it('tool blocker con rule_id y evidencia válida ⇒ permanece blocker', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'T-4',
            origin: FindingOrigin.Tool,
            severity: ReviewSeverity.Blocker,
            rule_id: 'rule-x',
            evidence: [validEvidence()],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.review).not.toBeNull();
    expect(report.findings[0].severity).toBe(ReviewSeverity.Blocker);
    expect(report.verdict?.value).toBe(VerdictValue.ChangesRequired);
    expect(report.event).toBe(VerdictEvent.RequestChanges);
  });

  it('spec blocker sin rule_id ⇒ invalid (origen tool-backed distinto de tool)', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'S-1',
            origin: FindingOrigin.Spec,
            severity: ReviewSeverity.Blocker,
            evidence: [validEvidence()],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(false);
    expect(report.errors.some((e) => e.message.includes('rule_id'))).toBe(true);
  });
});

describe('validateReview (head binding, quote exactness y symlinks)', () => {
  it('head_sha no coincide con expectedHeadSha ⇒ invalid nombrando head_sha', async () => {
    const report = await validateReview(validReview({ head_sha: 'a'.repeat(40) }), {
      ...options,
      expectedHeadSha: 'b'.repeat(40),
    });

    expect(report.valid).toBe(false);
    expect(report.review).toBeNull();
    expect(issueError(report, 'head_sha: review is for')).toBeDefined();
    expect(report.errors[0].field).toBe('head_sha');
  });

  it('pack_hash no coincide con expectedPackHash ⇒ invalid nombrando pack_hash', async () => {
    const report = await validateReview(validReview({ pack_hash: 'a'.repeat(64) }), {
      ...options,
      expectedPackHash: 'b'.repeat(64),
    });

    expect(report.valid).toBe(false);
    expect(report.errors[0].field).toBe('pack_hash');
    expect(report.errors[0].message).toContain('review pack_hash is');
  });

  it('quote parcial que no cubre el rango citado ⇒ evidencia inválida (blocker agent degrada)', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'A-Q',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Agent,
            evidence: [validEvidence({ quote: 'export' })],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.evidence).toHaveLength(1);
    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('quote mismatch');
    expect(report.findings[0].severity).toBe(ReviewSeverity.Important);
  });

  it('quote exacto del rango de líneas sigue siendo válido', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({
            id: 'E-Q',
            severity: ReviewSeverity.Important,
            evidence: [validEvidence({ line: 1, end_line: 2, quote: 'export const x = 1;\nexport const y = 2;' })],
          }),
        ],
      }),
      options,
    );

    expect(report.valid).toBe(true);
    expect(report.evidence[0].valid).toBe(true);
  });

  it('symlink dentro del head que apunta fuera ⇒ evidencia inválida', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'tecolote-outside-'));
    const outsideFile = join(outsideDir, 'outside.ts');
    const symlinkPath = join(headDir, 'src', 'escape.ts');
    try {
      await writeFile(outsideFile, 'export const x = 1;\n', 'utf8');
      await symlink(outsideFile, symlinkPath);

      const report = await validateReview(
        validReview({
          findings: [
            validFinding({
              id: 'S-L',
              severity: ReviewSeverity.Important,
              evidence: [
                {
                  path: 'src/escape.ts',
                  line: 1,
                  quote: 'export const x = 1;',
                  content_sha256: createHash('sha256')
                    .update('export const x = 1;\n')
                    .digest('hex'),
                },
              ],
            }),
          ],
        }),
        options,
      );

      expect(report.valid).toBe(true);
      expect(report.evidence[0].valid).toBe(false);
      expect(report.evidence[0].reason).toContain('symlink');
    } finally {
      await rm(symlinkPath, { force: true });
      await rm(outsideDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Fixtures v2 (Review `schema_version: "2"`)
// ---------------------------------------------------------------------------

function validEvidenceV2(overrides: Partial<EvidenceV2> = {}): EvidenceV2 {
  return { ...validEvidence(), side: 'new', ...overrides };
}

function validFindingV2(overrides: Partial<FindingV2> = {}): FindingV2 {
  return {
    id: 'F-1',
    severity: ReviewSeverity.Nit,
    category: FindingCategory.Correctness,
    origin: FindingOrigin.Tool,
    path: 'src/app.ts',
    start_line: 1,
    summary: 'summary',
    evidence: [],
    ...overrides,
  };
}

function validReviewV2(overrides: Partial<ReviewV2> = {}): ReviewV2 {
  return {
    schema_version: ReviewSchemaVersion.V2,
    head_sha: 'h'.repeat(40),
    source_hash: 's'.repeat(64),
    evidence_hash: 'e'.repeat(64),
    findings: [],
    ...overrides,
  };
}

function diagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
  return {
    tool: 'eslint',
    rule_id: 'rule-x',
    path: 'src/app.ts',
    line: 1,
    severity: DiagnosticSeverity.Error,
    message: 'msg',
    fingerprint: 'fp-1',
    exit_code: 0,
    ...overrides,
  };
}

function changedFile(overrides: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path: 'src/app.ts',
    status: ChangedFileStatus.Modified,
    additions: 1,
    deletions: 0,
    language: 'ts',
    binary: false,
    hunks: [],
    changed_line_ranges: { new: [], old: [] },
    ...overrides,
  };
}

/** Blocker `tool` v2 con evidencia anclada y fingerprint que matchea el pack. */
function anchoredToolBlockerV2(overrides: Partial<FindingV2> = {}): FindingV2 {
  return validFindingV2({
    id: 'T-1',
    severity: ReviewSeverity.Blocker,
    origin: FindingOrigin.Tool,
    rule_id: 'rule-x',
    diagnostic_fingerprint: 'fp-1',
    evidence: [validEvidenceV2()],
    ...overrides,
  });
}

/** Opciones v2: mismas que v1 + un diagnóstico del pack (`fp-1` en `rule-x@src/app.ts:1`). */
function v2Options(overrides: Partial<ReviewValidationOptions> = {}): ReviewValidationOptions {
  return { ...options, v2: { diagnostics: [diagnostic()] }, ...overrides };
}

describe('validateReview (regla 1: degradaciones v2)', () => {
  it('important v2 sin evidencia válida ⇒ degrada a nit y no genera inline', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({ id: 'I-1', severity: ReviewSeverity.Important, evidence: [] }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Nit);
    expect(report.downgrades).toEqual([
      {
        finding_id: 'I-1',
        from: ReviewSeverity.Important,
        to: ReviewSeverity.Nit,
        reason: 'important finding has no valid evidence; downgraded to nit',
      },
    ]);
    expect(renderReview(report.review!).inline_comments).toEqual([]);
    expect(report.verdict?.value).toBe(VerdictValue.LooksGood);
  });

  it('important v2 con evidencia inválida (quote mismatch) ⇒ degrada a nit', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'I-2',
            severity: ReviewSeverity.Important,
            evidence: [validEvidenceV2({ quote: 'wrong quote' })],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Nit);
    expect(report.downgrades).toEqual([
      expect.objectContaining({
        finding_id: 'I-2',
        from: ReviewSeverity.Important,
        to: ReviewSeverity.Nit,
      }),
    ]);
  });

  it('agent blocker v2 sin evidencia encadena blocker→important→nit (dos registros)', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'A-1',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Agent,
            evidence: [],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Nit);
    expect(report.downgrades).toEqual([
      {
        finding_id: 'A-1',
        from: ReviewSeverity.Blocker,
        to: ReviewSeverity.Important,
        reason: 'agent blocker has no valid evidence; downgraded to important',
      },
      {
        finding_id: 'A-1',
        from: ReviewSeverity.Important,
        to: ReviewSeverity.Nit,
        reason: 'important finding has no valid evidence; downgraded to nit',
      },
    ]);
    expect(report.verdict?.value).toBe(VerdictValue.LooksGood);
  });
});

describe('validateReview (regla 2: fingerprint tool-backed v2)', () => {
  it('tool blocker v2 con fingerprint match y evidencia anclada ⇒ válido', async () => {
    const report = await validateReview(
      validReviewV2({ findings: [anchoredToolBlockerV2()] }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.review).not.toBeNull();
    expect(report.findings[0].severity).toBe(ReviewSeverity.Blocker);
    expect(report.verdict?.value).toBe(VerdictValue.ChangesRequired);
    expect(report.errors).toEqual([]);
  });

  it('tool blocker v2 con fingerprint de otra línea ⇒ inválido nombrando field, id y fingerprint', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          anchoredToolBlockerV2({ diagnostic_fingerprint: 'fp-other' }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(false);
    expect(report.review).toBeNull();
    const error = report.errors[0];
    expect(error.field).toBe('findings[T-1].diagnostic_fingerprint');
    expect(error.finding_id).toBe('T-1');
    expect(error.message).toContain('T-1');
    expect(error.message).toContain('fp-other');
  });

  it('tool blocker v2 sin diagnostic_fingerprint ⇒ inválido nombrando id y "missing"', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'T-1',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Tool,
            rule_id: 'rule-x',
            evidence: [validEvidenceV2()],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(false);
    const error = report.errors[0];
    expect(error.field).toBe('findings[T-1].diagnostic_fingerprint');
    expect(error.finding_id).toBe('T-1');
    expect(error.message).toContain('T-1');
    expect(error.message).toContain('diagnostic_fingerprint is missing');
  });

  it('important v2 origin policy sin fingerprint ⇒ inválido', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'P-1',
            severity: ReviewSeverity.Important,
            origin: FindingOrigin.Policy,
            rule_id: 'rule-x',
            evidence: [validEvidenceV2()],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(false);
    const error = report.errors.find((e) => e.finding_id === 'P-1');
    expect(error).toBeDefined();
    expect(error?.field).toBe('findings[P-1].diagnostic_fingerprint');
    expect(error?.message).toContain('diagnostic_fingerprint is missing');
  });
});

describe('validateReview (regla 3: anclaje v2)', () => {
  it('blocker v2 con evidencia válida de otro path ⇒ inválido nombrando el ancla', async () => {
    const otherContent = 'export const z = 3;\n';
    await writeFile(join(headDir, 'src', 'other.ts'), otherContent, 'utf8');
    const otherHash = createHash('sha256').update(otherContent).digest('hex');

    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'B-1',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Agent,
            path: 'src/app.ts',
            start_line: 1,
            evidence: [
              validEvidenceV2({
                path: 'src/other.ts',
                quote: 'export const z = 3;',
                content_sha256: otherHash,
              }),
            ],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(false);
    expect(report.evidence[0].valid).toBe(true);
    const error = report.errors[0];
    expect(error.field).toBe('findings[B-1].evidence');
    expect(error.finding_id).toBe('B-1');
    expect(error.message).toBe('finding B-1: no valid evidence anchors src/app.ts:1-1');
  });

  it('blocker v2 con evidencia de rango que no cubre ⇒ inválido', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'B-2',
            severity: ReviewSeverity.Blocker,
            origin: FindingOrigin.Agent,
            path: 'src/app.ts',
            start_line: 1,
            end_line: 2,
            evidence: [validEvidenceV2({ line: 1, end_line: 1 })],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(false);
    expect(report.evidence[0].valid).toBe(true);
    expect(report.errors[0].message).toBe('finding B-2: no valid evidence anchors src/app.ts:1-2');
  });

  it('nit v2 sin evidencia ⇒ válido (exento de reglas)', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({ id: 'N-1', severity: ReviewSeverity.Nit, evidence: [] }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Nit);
    expect(report.downgrades).toEqual([]);
    expect(report.verdict?.value).toBe(VerdictValue.LooksGood);
  });
});

describe('validateReview (regla 4: evidencia side old contra merge-base)', () => {
  let repoDir: string;
  let mergeBase: string;
  const DELETED = 'deleted-1\ndeleted-2\ndeleted-3';
  const deletedHash = createHash('sha256').update(DELETED).digest('hex');

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), 'tecolote-validate-v2-old-'));
    await runGit(['init', '--quiet'], repoDir);
    await runGit(['config', 'user.email', 'test@example.com'], repoDir);
    await runGit(['config', 'user.name', 'Test'], repoDir);
    await writeFile(join(repoDir, 'deleted.ts'), DELETED, 'utf8');
    await runGit(['add', '-A'], repoDir);
    await runGit(['commit', '--quiet', '-m', 'base'], repoDir);
    mergeBase = (await runGit(['rev-parse', 'HEAD'], repoDir)).stdout.trim();
    await rm(join(repoDir, 'deleted.ts'));
    await runGit(['add', '-A'], repoDir);
    await runGit(['commit', '--quiet', '-m', 'head'], repoDir);
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  function oldEvidence(overrides: Partial<EvidenceV2> = {}): EvidenceV2 {
    return {
      path: 'deleted.ts',
      side: 'old',
      line: 1,
      quote: 'deleted-1',
      content_sha256: deletedHash,
      ...overrides,
    };
  }

  it('side old válido (quote y sha del blob del merge-base) ⇒ evidence valid', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'O-1',
            severity: ReviewSeverity.Nit,
            path: 'deleted.ts',
            evidence: [oldEvidence()],
          }),
        ],
      }),
      { ...options, headDir: repoDir, v2: { diagnostics: [], mergeBase } },
    );

    expect(report.valid).toBe(true);
    expect(report.evidence[0].valid).toBe(true);
    expect(report.evidence[0].reason).toBeNull();
  });

  it('side old con content_sha256 del head ⇒ hash mismatch nombrando merge-base', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'O-2',
            severity: ReviewSeverity.Nit,
            path: 'deleted.ts',
            evidence: [oldEvidence({ content_sha256: 'f'.repeat(64) })],
          }),
        ],
      }),
      { ...options, headDir: repoDir, v2: { diagnostics: [], mergeBase } },
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('hash mismatch');
    expect(report.evidence[0].reason).toContain('merge-base');
  });

  it('side old sin mergeBase ⇒ missing-merge-base', async () => {
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'O-3',
            severity: ReviewSeverity.Nit,
            path: 'deleted.ts',
            evidence: [oldEvidence()],
          }),
        ],
      }),
      { ...options, headDir: repoDir, v2: { diagnostics: [] } },
    );

    expect(report.evidence[0].valid).toBe(false);
    expect(report.evidence[0].reason).toContain('missing-merge-base');
  });
});

describe('validateReview (regla 5: inline fuera del diff)', () => {
  it('blocker v2 válido fuera del diff ⇒ sin inline pero presente en el body', async () => {
    const report = await validateReview(
      validReviewV2({ findings: [anchoredToolBlockerV2()] }),
      v2Options(),
    );
    expect(report.valid).toBe(true);

    const out = renderReview(report.review!, {
      changedFiles: [
        changedFile({ changed_line_ranges: { new: [{ start: 5, end: 5 }], old: [] } }),
      ],
      evidenceValidations: report.evidence,
    });

    expect(out.inline_comments).toEqual([]);
    expect(out.body).toContain('`T-1`');
  });

  it('el mismo finding dentro del diff ⇒ sí emite inline', async () => {
    const report = await validateReview(
      validReviewV2({ findings: [anchoredToolBlockerV2()] }),
      v2Options(),
    );

    const out = renderReview(report.review!, {
      changedFiles: [
        changedFile({ changed_line_ranges: { new: [{ start: 1, end: 2 }], old: [] } }),
      ],
      evidenceValidations: report.evidence,
    });

    expect(out.inline_comments).toHaveLength(1);
    expect(out.inline_comments[0]).toMatchObject({ path: 'src/app.ts', line: 1 });
  });
});

describe('validateReview (schema e identidad v2)', () => {
  it('v2 con verdict declarado ⇒ inválido nombrando verdict', async () => {
    const report = await validateReview(
      {
        ...validReviewV2(),
        verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
      } as unknown,
      v2Options(),
    );

    expect(report.valid).toBe(false);
    expect(report.review).toBeNull();
    const error = report.errors.find((e) => e.field === 'verdict');
    expect(error).toBeDefined();
    expect(error?.message).toContain('must omit verdict');
  });

  it('v2 con pack_hash ⇒ inválido nombrando pack_hash', async () => {
    const report = await validateReview(
      { ...validReviewV2(), pack_hash: 'p'.repeat(64) } as unknown,
      v2Options(),
    );

    expect(report.valid).toBe(false);
    const error = report.errors.find((e) => e.field === 'pack_hash');
    expect(error).toBeDefined();
    expect(error?.message).toContain('must omit pack_hash');
  });

  it('v2 sin side en una evidencia ⇒ error nombrando findings[F-1].evidence[0].side', async () => {
    const evidenceWithoutSide = {
      path: 'src/app.ts',
      line: 1,
      quote: 'export const x = 1;',
      content_sha256: fileHash,
    };
    const report = await validateReview(
      validReviewV2({
        findings: [
          validFindingV2({
            id: 'F-1',
            severity: ReviewSeverity.Nit,
            evidence: [evidenceWithoutSide as unknown as EvidenceV2],
          }),
        ],
      }),
      v2Options(),
    );

    expect(report.valid).toBe(false);
    const error = report.errors.find((e) => e.field === 'findings[F-1].evidence[0].side');
    expect(error).toBeDefined();
  });

  it('expectedSourceHash / expectedEvidenceHash distintos ⇒ error con campo y ambos valores', async () => {
    const report = await validateReview(validReviewV2(), {
      ...options,
      v2: {
        diagnostics: [],
        expectedSourceHash: 'x'.repeat(64),
        expectedEvidenceHash: 'y'.repeat(64),
      },
    });

    expect(report.valid).toBe(false);
    const src = report.errors.find((e) => e.field === 'source_hash');
    expect(src).toBeDefined();
    expect(src?.message).toContain('s'.repeat(64));
    expect(src?.message).toContain('x'.repeat(64));
    const ev = report.errors.find((e) => e.field === 'evidence_hash');
    expect(ev).toBeDefined();
    expect(ev?.message).toContain('e'.repeat(64));
    expect(ev?.message).toContain('y'.repeat(64));
  });

  it('v2 válido completo con blocker ⇒ valid true y verdict changes_required', async () => {
    const report = await validateReview(
      validReviewV2({ findings: [anchoredToolBlockerV2()] }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.review).not.toBeNull();
    expect(report.verdict?.value).toBe(VerdictValue.ChangesRequired);
    expect(report.event).toBe(VerdictEvent.RequestChanges);
  });

  it('v2 sin hallazgos ⇒ valid true y verdict looks_good', async () => {
    const report = await validateReview(validReviewV2(), v2Options());

    expect(report.valid).toBe(true);
    expect(report.verdict?.value).toBe(VerdictValue.LooksGood);
    expect(report.event).toBe(VerdictEvent.Comment);
  });

  it('regresión v1: verdict declarado sigue validando y las reglas v2 no aplican', async () => {
    const report = await validateReview(
      validReview({
        findings: [
          validFinding({ id: 'I-V1', severity: ReviewSeverity.Important, evidence: [] }),
        ],
        verdict: { value: VerdictValue.LooksGood, event: VerdictEvent.Comment },
      }),
      v2Options(),
    );

    expect(report.valid).toBe(true);
    expect(report.findings[0].severity).toBe(ReviewSeverity.Important);
    expect(report.downgrades).toEqual([]);
  });
});

describe('validateReview (fail-closed y robustez v2 — review 291)', () => {
  it('v2 sin contexto options.v2 ⇒ inválido nombrando schema_version (fail-closed)', async () => {
    const report = await validateReview(validReviewV2(), options);

    expect(report.valid).toBe(false);
    const err = report.errors.find((e) => e.field === 'schema_version');
    expect(err).toBeDefined();
    expect(err?.message).toContain('v2 pack context');
  });

  it('side old con mergeBase inexistente en el repo ⇒ merge-base-unreadable, no excepción', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'tecolote-validate-v2-unreadable-'));
    try {
      await runGit(['init', '--quiet'], repoDir);
      await runGit(['config', 'user.email', 'test@example.com'], repoDir);
      await runGit(['config', 'user.name', 'Test'], repoDir);
      await writeFile(join(repoDir, 'a.ts'), 'export const a = 1;\n', 'utf8');
      await runGit(['add', '-A'], repoDir);
      await runGit(['commit', '--quiet', '-m', 'base'], repoDir);

      const report = await validateReview(
        validReviewV2({
          findings: [
            validFindingV2({
              id: 'O-9',
              severity: ReviewSeverity.Nit,
              path: 'a.ts',
              evidence: [
                {
                  path: 'a.ts',
                  side: 'old',
                  line: 1,
                  quote: 'export const a = 1;',
                  content_sha256: 'f'.repeat(64),
                },
              ],
            }),
          ],
        }),
        { ...options, headDir: repoDir, v2: { diagnostics: [], mergeBase: '0'.repeat(40) } },
      );

      expect(report.valid).toBe(true);
      expect(report.evidence[0].valid).toBe(false);
      expect(report.evidence[0].reason).toContain('merge-base-unreadable');
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it('lado derivado del ancla válida: evidencia old inválida antes del ancla new no descarta el inline', async () => {
    const finding = anchoredToolBlockerV2({
      evidence: [
        {
          path: 'src/app.ts',
          side: 'old',
          line: 1,
          quote: 'NO COINCIDE',
          content_sha256: 'f'.repeat(64),
        },
        validEvidenceV2({ side: 'new' }),
      ],
    });
    const report = await validateReview(validReviewV2({ findings: [finding] }), v2Options());

    expect(report.valid).toBe(true);
    expect(report.evidence.map((e) => e.valid)).toEqual([false, true]);

    const out = renderReview(report.review!, {
      changedFiles: [changedFile({ changed_line_ranges: { new: [{ start: 1, end: 2 }], old: [] } })],
      evidenceValidations: report.evidence,
    });
    expect(out.inline_comments).toHaveLength(1);
  });

  it('v1 conserva el formato histórico del field en campos anidados (evidence.0.line)', async () => {
    const review = validReview({
      findings: [
        validFinding({
          id: 'V-FMT',
          evidence: [{ ...validEvidence(), line: 0 }],
        }),
      ],
    });
    const report = await validateReview(review, options);

    expect(report.valid).toBe(false);
    expect(report.errors.some((e) => e.field === 'findings[V-FMT].evidence.0.line')).toBe(true);
  });
});
