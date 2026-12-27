import { describe, it, expect } from 'vitest';
import { computeEvidenceHash, computeSourceHash } from '../review/hash.js';
import {
  assembleReviewPack,
  buildCanonicalPayload,
  computePackHashFor,
  truncateChangedFiles,
  validateRequiredSections,
  assertRequiredSections,
} from '../review/pack.js';
import {
  ChangedFileStatus,
  CiState,
  CommandStatus,
  CoverageStatus,
  DiagnosticSeverity,
  PackVersion,
  PolicyStatus,
  RequirementSection,
  SymbolsProvider,
  SymbolsStatus,
  type AssembleReviewPackInput,
  type ChangedFile,
  type ChangedFileContentHashes,
  type ChangedFileV2,
  type Diagnostic,
  type EvidenceHashInput,
  type ReviewPack,
  type ReviewPolicy,
  type ReviewPolicyV2,
  type ReviewSymbols,
  type SourceHashInput,
} from '../types/review.types.js';

function makeFile(path: string, additions: number, deletions: number): ChangedFile {
  return {
    path,
    status: ChangedFileStatus.Modified,
    additions,
    deletions,
    language: null,
    binary: false,
    hunks: [],
    changed_line_ranges: { new: [], old: [] },
  };
}

function makePack(overrides: Partial<ReviewPack> = {}): ReviewPack {
  return {
    schema_version: 1,
    pack_version: PackVersion.V1,
    repo: 'octo/test-repo',
    pr_number: 42,
    head_sha: 'h'.repeat(40),
    base_sha: 'b'.repeat(40),
    merge_base: 'b'.repeat(40),
    changed_files: [makeFile('src/a.ts', 1, 1)],
    specs: {
      has_openspec: false,
      status: CommandStatus.Ran,
      requirements: [],
      validation: { status: CommandStatus.Ran, exit_code: 0, stdout: '', stderr: '' },
    },
    ci: { state: CiState.NoChecks, total_count: 0, statuses: [] },
    policy: {
      status: PolicyStatus.Missing,
      symbols: SymbolsProvider.None,
      checks: [],
      rules: [],
      limits: { max_files: 80, max_diff_lines: 3000 },
    },
    limits: { max_files: 80, max_diff_lines: 3000, truncated: false, omitted: [] },
    coverage: { analyzers: [{ tool: 'tsc', status: CoverageStatus.Skipped }] },
    symbols: { status: SymbolsStatus.Skipped, provider: null, confidence: null, reason: null },
    diagnostics: [],
    pack_hash: '0'.repeat(64),
    ...overrides,
  };
}

describe('validateRequiredSections', () => {
  it('no reporta secciones faltantes en un pack completo', () => {
    expect(validateRequiredSections(makePack())).toEqual([]);
  });

  it('nombra `changed_files` cuando falta', () => {
    const pack = makePack();
    delete (pack as { changed_files?: unknown }).changed_files;
    expect(validateRequiredSections(pack)).toEqual(['changed_files']);
  });

  it('nombra `specs` cuando falta', () => {
    const pack = makePack();
    delete (pack as { specs?: unknown }).specs;
    expect(validateRequiredSections(pack)).toEqual(['specs']);
  });

  it('assertRequiredSections lanza un error que nombra la sección faltante', () => {
    const pack = makePack();
    delete (pack as { specs?: unknown }).specs;
    expect(() => assertRequiredSections(pack)).toThrow(/specs/);
  });
});

describe('canonical payload y hash', () => {
  it('excluye pack_hash del payload canónico', () => {
    const payload = buildCanonicalPayload(makePack());
    expect(payload).not.toHaveProperty('pack_hash');
  });

  it('el hash no depende de pack_hash (derivado) y es un sha256 hex estable', () => {
    const a = computePackHashFor(makePack({ pack_hash: '0'.repeat(64) }));
    const b = computePackHashFor(makePack({ pack_hash: 'f'.repeat(64) }));

    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('excluye symbols del payload canónico y el hash no cambia entre symbols ok y unavailable', () => {
    const base = makePack();
    const okPack = makePack({
      symbols: {
        status: SymbolsStatus.Ok,
        provider: SymbolsProvider.Codegraph,
        confidence: 0.6,
        reason: null,
        changed_symbols: [{ name: 'a', kind: 'function', path: 'src/a.ts', line: 1 }],
        callers: [],
        callees: [],
        impacted_tests: [],
      },
    });
    const unavailablePack = makePack({
      symbols: {
        status: SymbolsStatus.Unavailable,
        provider: SymbolsProvider.Codegraph,
        confidence: null,
        reason: 'codegraph symbols budget exhausted (25000 ms)',
      },
    });

    const canonical = buildCanonicalPayload(okPack);
    expect(canonical).not.toHaveProperty('symbols');
    expect(canonical).not.toHaveProperty('pack_hash');
    expect(computePackHashFor(okPack)).toBe(computePackHashFor(unavailablePack));
    expect(computePackHashFor(okPack)).toBe(computePackHashFor(base));
    // El pack original conserva su sección symbols.
    expect(okPack.symbols.status).toBe(SymbolsStatus.Ok);
    expect(unavailablePack.symbols.status).toBe(SymbolsStatus.Unavailable);
  });

  it('el hash cambia cuando cambia el head_sha', () => {
    const a = makePack({ head_sha: 'a'.repeat(40) });
    const b = makePack({ head_sha: 'c'.repeat(40) });
    expect(computePackHashFor(a)).not.toBe(computePackHashFor(b));
  });

  it('normaliza tiempos y orden de openspec list sólo en el payload canónico', () => {
    const rawA = 'Changes:\n  alpha  just now\n  beta  5m ago\n';
    const rawB = 'Changes:\n  beta  5m ago\n  alpha  just now\n';
    const specsFor = (stdout: string) => ({
      has_openspec: true,
      status: CommandStatus.Ran,
      requirements: [],
      validation: { status: CommandStatus.Ran, exit_code: 0, stdout: 'all valid 2m ago', stderr: '' },
      list: { status: CommandStatus.Ran, exit_code: 0, stdout, stderr: '' },
    });
    const a = makePack({ specs: specsFor(rawA) });
    const b = makePack({ specs: specsFor(rawB) });

    const canonicalA = buildCanonicalPayload(a);
    const canonicalB = buildCanonicalPayload(b);

    expect(canonicalA.specs.list?.stdout).toBe(
      'Changes:\n  alpha  <relative-time>\n  beta  <relative-time>\n',
    );
    expect(canonicalB.specs.list?.stdout).toBe(canonicalA.specs.list?.stdout);
    expect(canonicalA.specs.validation.stdout).toBe('all valid <relative-time>');
    expect(computePackHashFor(a)).toBe(computePackHashFor(b));
    // El pack original conserva la evidencia cruda.
    expect(a.specs.list?.stdout).toBe(rawA);
    expect(b.specs.list?.stdout).toBe(rawB);
  });
});

describe('truncateChangedFiles', () => {
  it('no trunca cuando todo cabe y ordena por path ascendente', () => {
    const files = [makeFile('b.ts', 1, 1), makeFile('a.ts', 2, 2), makeFile('c.ts', 1, 1)];

    const { kept, limits } = truncateChangedFiles(files, { max_files: 10, max_diff_lines: 100 });

    expect(kept.map((f) => f.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(limits).toEqual({
      max_files: 10,
      max_diff_lines: 100,
      truncated: false,
      omitted: [],
    });
  });

  it('trunca por max_files y declara los omitidos ordenados', () => {
    const files = [makeFile('c.ts', 1, 1), makeFile('a.ts', 1, 1), makeFile('b.ts', 1, 1)];

    const { kept, limits } = truncateChangedFiles(files, { max_files: 2, max_diff_lines: 100 });

    expect(kept.map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
    expect(limits.truncated).toBe(true);
    expect(limits.omitted).toEqual(['c.ts']);
  });

  it('trunca por max_diff_lines usando additions + deletions como peso', () => {
    const files = [
      makeFile('a.ts', 5, 5), // 10 líneas
      makeFile('b.ts', 3, 3), // 6 líneas
      makeFile('c.ts', 1, 1), // 2 líneas
    ];

    const { kept, limits } = truncateChangedFiles(files, { max_files: 10, max_diff_lines: 12 });

    // a.ts (10) cabe; b.ts (6) no cabe (10+6 > 12); c.ts (2) sí cabe (10+2 == 12).
    expect(kept.map((f) => f.path)).toEqual(['a.ts', 'c.ts']);
    expect(limits.omitted).toEqual(['b.ts']);
    expect(limits.truncated).toBe(true);
  });

  it('omite sin duplicados aunque el input repita paths', () => {
    const files = [
      makeFile('a.ts', 1, 1),
      makeFile('a.ts', 1, 1),
      makeFile('b.ts', 1, 1),
    ];

    const { limits } = truncateChangedFiles(files, { max_files: 1, max_diff_lines: 100 });

    expect(limits.omitted).toEqual(['a.ts', 'b.ts']);
  });

  it('un archivo que excede por sí solo max_diff_lines queda omitido', () => {
    const files = [makeFile('huge.ts', 100, 100), makeFile('small.ts', 1, 1)];

    const { kept, limits } = truncateChangedFiles(files, { max_files: 10, max_diff_lines: 50 });

    expect(kept.map((f) => f.path)).toEqual(['small.ts']);
    expect(limits.omitted).toEqual(['huge.ts']);
    expect(limits.truncated).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Pack v2: source_hash / evidence_hash (change `version-review-evidence`, 1.2).
// ---------------------------------------------------------------------------

function makeAssembleInput(
  overrides: Partial<AssembleReviewPackInput> = {},
): AssembleReviewPackInput {
  return {
    repo: 'octo/test-repo',
    prNumber: 42,
    baseSha: 'b'.repeat(40),
    headSha: 'h'.repeat(40),
    mergeBase: 'm'.repeat(40),
    changedFiles: [makeFile('src/a.ts', 2, 1)],
    specs: {
      has_openspec: true,
      status: CommandStatus.Ran,
      requirements: [
        {
          name: 'Req',
          text: 'The system SHALL foo.',
          path: 'openspec/specs/cap/spec.md',
          line: 3,
          section: RequirementSection.Added,
        },
      ],
      validation: { status: CommandStatus.Ran, exit_code: 0, stdout: 'all valid', stderr: '' },
      list: {
        status: CommandStatus.Ran,
        exit_code: 0,
        stdout: 'Changes:\n  alpha\n  beta\n',
        stderr: '',
      },
    },
    ci: { state: CiState.Pending, total_count: 0, statuses: [] },
    policy: {
      status: PolicyStatus.Missing,
      symbols: SymbolsProvider.None,
      checks: [],
      rules: [],
      limits: { max_files: 80, max_diff_lines: 3000 },
    },
    coverage: { analyzers: [{ tool: 'tsc', status: CoverageStatus.Ran }] },
    diagnostics: [],
    ...overrides,
  };
}

function makePolicyV2(overrides: Partial<ReviewPolicyV2> = {}): ReviewPolicyV2 {
  return {
    status: PolicyStatus.Missing,
    symbols: SymbolsProvider.None,
    checks: [],
    rules: [],
    limits: { max_files: 80, max_diff_lines: 3000 },
    source_sha256: null,
    ...overrides,
  };
}

function makeContentHash(
  path: string,
  head: string | null,
  mergeBase: string | null,
): ChangedFileContentHashes {
  return {
    path,
    head_content_sha256: head,
    merge_base_content_sha256: mergeBase,
  };
}

function makeFileV2(
  path: string,
  head: string | null,
  mergeBase: string | null,
): ChangedFileV2 {
  return {
    ...makeFile(path, 2, 1),
    head_content_sha256: head,
    merge_base_content_sha256: mergeBase,
  };
}

/** Input v2 completo: `policy` v2 y hashes de contenido para `src/a.ts`. */
function makeAssembleInputV2(
  overrides: Partial<AssembleReviewPackInput> = {},
): AssembleReviewPackInput {
  return {
    ...makeAssembleInput(),
    policy: makePolicyV2(),
    contentHashes: [makeContentHash('src/a.ts', 'a'.repeat(64), 'b'.repeat(64))],
    ...overrides,
  };
}

function fixedSourceInput(overrides: Partial<SourceHashInput> = {}): SourceHashInput {
  return {
    repo: 'octo/fixed-repo',
    pr_number: 42,
    base_sha: 'b'.repeat(40),
    head_sha: 'h'.repeat(40),
    merge_base: 'm'.repeat(40),
    changed_files: [makeFileV2('src/a.ts', 'a'.repeat(64), 'b'.repeat(64))],
    specs: {
      has_openspec: true,
      requirements: [
        {
          name: 'Req',
          text: 'The system SHALL foo.',
          path: 'openspec/specs/cap/spec.md',
          line: 3,
          section: RequirementSection.Added,
        },
      ],
    },
    policy: makePolicyV2(),
    limits: { max_files: 80, max_diff_lines: 3000 },
    ...overrides,
  };
}

function fixedEvidenceInput(overrides: Partial<EvidenceHashInput> = {}): EvidenceHashInput {
  return {
    source_hash: 's'.repeat(64),
    ci: {
      state: CiState.Pending,
      total_count: 1,
      statuses: [{ context: 'ci', status: 'pending', description: '', target_url: '' }],
    },
    specs: {
      status: CommandStatus.Ran,
      validation: { status: CommandStatus.Ran, exit_code: 0, stdout: 'all valid', stderr: '' },
      list: {
        status: CommandStatus.Ran,
        exit_code: 0,
        stdout: 'Changes:\n  alpha\n  beta\n',
        stderr: '',
      },
    },
    coverage: { analyzers: [{ tool: 'tsc', status: CoverageStatus.Ran }] },
    diagnostics: [],
    limits: { truncated: false, omitted: [] },
    ...overrides,
  };
}

describe('pack v2: source_hash y evidence_hash', () => {
  it('(a) dos packs v2 con distinto ci.state comparten source_hash y difieren en evidence_hash', () => {
    const pending = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });
    const success = assembleReviewPack({
      ...makeAssembleInputV2(),
      packVersion: PackVersion.V2,
      ci: { state: CiState.Success, total_count: 0, statuses: [] },
    });

    expect(pending.source_hash).toBe(success.source_hash);
    expect(pending.evidence_hash).not.toBe(success.evidence_hash);
  });

  it('(b) dos policies inválidas con el MISMO error y distinto contenido crudo producen distinto source_hash (review 277 F-2)', () => {
    // `max_files: 0` y `max_files: -3` colapsan al mismo error de validación y
    // la misma policy efectiva; sólo `source_sha256` (hash del crudo) las separa.
    const sameError: ReviewPolicyV2 = makePolicyV2({
      status: PolicyStatus.Invalid,
      error: 'limits.max_files must be a positive integer',
    });
    const policyA: ReviewPolicyV2 = { ...sameError, source_sha256: '1'.repeat(64) };
    const policyB: ReviewPolicyV2 = { ...sameError, source_sha256: '2'.repeat(64) };

    expect(policyA.error).toBe(policyB.error);

    const a = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2, policy: policyA });
    const b = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2, policy: policyB });

    expect(a.source_hash).not.toBe(b.source_hash);
  });

  it('(b) dos policies inválidas con distinto error producen distinto source_hash', () => {
    const policyA: ReviewPolicyV2 = makePolicyV2({
      status: PolicyStatus.Invalid,
      error: 'malformed YAML at line 1',
    });
    const policyB: ReviewPolicyV2 = { ...policyA, error: 'unsupported version 99' };

    const a = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2, policy: policyA });
    const b = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2, policy: policyB });

    expect(a.source_hash).not.toBe(b.source_hash);
  });

  it('(c) symbols no entra en source_hash ni evidence_hash', () => {
    const okSymbols: ReviewSymbols = {
      status: SymbolsStatus.Ok,
      provider: SymbolsProvider.Codegraph,
      confidence: 0.6,
      reason: null,
      changed_symbols: [{ name: 'a', kind: 'function', path: 'src/a.ts', line: 1 }],
      callers: [],
      callees: [],
      impacted_tests: [],
    };
    const unavailableSymbols: ReviewSymbols = {
      status: SymbolsStatus.Unavailable,
      provider: SymbolsProvider.Codegraph,
      confidence: null,
      reason: 'codegraph symbols budget exhausted',
    };

    const ok = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2, symbols: okSymbols });
    const unavailable = assembleReviewPack({
      ...makeAssembleInputV2(),
      packVersion: PackVersion.V2,
      symbols: unavailableSymbols,
    });

    expect(ok.source_hash).toBe(unavailable.source_hash);
    expect(ok.evidence_hash).toBe(unavailable.evidence_hash);
  });

  it('(d) evidence_hash cambia con coverage.analyzers y source_hash no', () => {
    const base = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });
    const changed = assembleReviewPack({
      ...makeAssembleInputV2(),
      packVersion: PackVersion.V2,
      coverage: { analyzers: [{ tool: 'eslint', status: CoverageStatus.Ran }] },
    });

    expect(changed.source_hash).toBe(base.source_hash);
    expect(changed.evidence_hash).not.toBe(base.evidence_hash);
  });

  it('(d) evidence_hash cambia con diagnostics y source_hash no', () => {
    const diag: Diagnostic = {
      tool: 'tsc',
      rule_id: 'R1',
      path: 'src/a.ts',
      line: 2,
      severity: DiagnosticSeverity.Warning,
      message: 'msg',
      fingerprint: 'f'.repeat(64),
      exit_code: 0,
    };
    const base = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });
    const changed = assembleReviewPack({
      ...makeAssembleInputV2(),
      packVersion: PackVersion.V2,
      diagnostics: [diag],
    });

    expect(changed.source_hash).toBe(base.source_hash);
    expect(changed.evidence_hash).not.toBe(base.evidence_hash);
  });

  it('(d) evidence_hash cambia con limits.truncated/omitted', () => {
    const sourceHash = computeSourceHash(fixedSourceInput());
    const a = computeEvidenceHash({ ...fixedEvidenceInput(), source_hash: sourceHash });
    const b = computeEvidenceHash({
      ...fixedEvidenceInput(),
      source_hash: sourceHash,
      limits: { truncated: true, omitted: ['src/omitted.ts'] },
    });

    expect(a).not.toBe(b);
  });

  it('(d) evidence_hash cambia con specs.status/validation/list y source_hash no', () => {
    const base = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });
    const changed = assembleReviewPack({
      ...makeAssembleInputV2(),
      packVersion: PackVersion.V2,
      specs: {
        has_openspec: true,
        status: CommandStatus.Unavailable,
        requirements: [
          {
            name: 'Req',
            text: 'The system SHALL foo.',
            path: 'openspec/specs/cap/spec.md',
            line: 3,
            section: RequirementSection.Added,
          },
        ],
        validation: { status: CommandStatus.Ran, exit_code: 1, stdout: 'invalid', stderr: 'err' },
        list: { status: CommandStatus.Ran, exit_code: 0, stdout: 'Changes:\n  gamma\n', stderr: '' },
      },
    });

    expect(changed.source_hash).toBe(base.source_hash);
    expect(changed.evidence_hash).not.toBe(base.evidence_hash);
  });

  it('(d) source_hash cambia con changed_files, limits.max_files o policy', () => {
    const base = fixedSourceInput();
    const sourceBase = computeSourceHash(base);

    const changedFiles = computeSourceHash({
      ...base,
      changed_files: [makeFileV2('src/b.ts', 'c'.repeat(64), 'd'.repeat(64))],
    });
    const changedLimits = computeSourceHash({ ...base, limits: { max_files: 10, max_diff_lines: 3000 } });
    const changedPolicy = computeSourceHash({ ...base, policy: { ...base.policy, rules: ['no secrets'] } });

    expect(changedFiles).not.toBe(sourceBase);
    expect(changedLimits).not.toBe(sourceBase);
    expect(changedPolicy).not.toBe(sourceBase);
  });

  it('(e) goldens v2 del fixture fijo (source_hash y evidence_hash estables)', () => {
    // Golden v2 del fixture `makeAssembleInputV2()` (política v2 + hashes de
    // contenido de `src/a.ts`). Los valores se fijaron una vez con la
    // implementación; este test NO recalcula el hash.
    const pack = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });
    expect(pack.source_hash).toBe('5eab6ae2e7a8a8f5534147ff0cb094d42ed501bc3b7d3e6a69d2c247cf958e98');
    expect(pack.evidence_hash).toBe('b6428c746b97f2da2429f48120441a796ea8648c0c095a454e5af0dd3733b5b2');
  });

  it('pack v2 lleva pack_version v2, source_hash y evidence_hash y no pack_hash', () => {
    const pack = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });

    expect(pack.pack_version).toBe(PackVersion.V2);
    expect(pack.source_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pack.evidence_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pack).not.toHaveProperty('pack_hash');
  });

  it('sin packVersion el pack v1 queda igual (pack_hash presente, sin source_hash)', () => {
    const pack = assembleReviewPack(makeAssembleInput());

    expect(pack.pack_version).toBe(PackVersion.V1);
    expect(pack.pack_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(pack).not.toHaveProperty('source_hash');
    expect(pack).not.toHaveProperty('evidence_hash');
  });
});

// ---------------------------------------------------------------------------
// Pack v2: hashes de contenido por archivo y policy.source_sha256 (1.3).
// ---------------------------------------------------------------------------

describe('pack v2: hashes de contenido por archivo y policy.source_sha256', () => {
  it('llena head_content_sha256 y merge_base_content_sha256 por archivo desde contentHashes', () => {
    const pack = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });

    expect(pack.changed_files).toHaveLength(1);
    expect(pack.changed_files[0]).toMatchObject({
      path: 'src/a.ts',
      head_content_sha256: 'a'.repeat(64),
      merge_base_content_sha256: 'b'.repeat(64),
    });
    expect(pack.policy.source_sha256).toBeNull();
  });

  it('cambiar el hash de contenido de un archivo cambia source_hash y evidence_hash', () => {
    const base = assembleReviewPack({ ...makeAssembleInputV2(), packVersion: PackVersion.V2 });
    const moved = assembleReviewPack({
      ...makeAssembleInputV2(),
      packVersion: PackVersion.V2,
      contentHashes: [makeContentHash('src/a.ts', 'c'.repeat(64), 'b'.repeat(64))],
    });

    expect(moved.source_hash).not.toBe(base.source_hash);
    expect(moved.evidence_hash).not.toBe(base.evidence_hash);
  });

  it('acepta hashes null (borrado en head / nuevo en merge-base)', () => {
    const pack = assembleReviewPack({
      ...makeAssembleInputV2({
        changedFiles: [
          { ...makeFile('src/gone.ts', 0, 1), status: ChangedFileStatus.Deleted },
          { ...makeFile('src/new.ts', 1, 0), status: ChangedFileStatus.Added },
        ],
        contentHashes: [
          makeContentHash('src/gone.ts', null, 'e'.repeat(64)),
          makeContentHash('src/new.ts', 'f'.repeat(64), null),
        ],
      }),
      packVersion: PackVersion.V2,
    });

    expect(pack.changed_files.map((f) => [f.path, f.head_content_sha256, f.merge_base_content_sha256])).toEqual([
      ['src/gone.ts', null, 'e'.repeat(64)],
      ['src/new.ts', 'f'.repeat(64), null],
    ]);
  });

  it('v2 exige hashes de contenido para cada archivo conservado y nombra el path', () => {
    expect(() =>
      assembleReviewPack({ ...makeAssembleInputV2({ contentHashes: [] }), packVersion: PackVersion.V2 }),
    ).toThrow(/src\/a\.ts/);
  });

  it('v2 no exige hashes de archivos truncados (omitidos)', () => {
    const pack = assembleReviewPack({
      ...makeAssembleInputV2({
        changedFiles: [makeFile('src/a.ts', 1, 1), makeFile('src/omitted.ts', 1, 1)],
        policy: makePolicyV2({ limits: { max_files: 1, max_diff_lines: 3000 } }),
        contentHashes: [makeContentHash('src/a.ts', 'a'.repeat(64), 'b'.repeat(64))],
      }),
      packVersion: PackVersion.V2,
    });

    expect(pack.changed_files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(pack.limits).toMatchObject({ truncated: true, omitted: ['src/omitted.ts'] });
  });

  it('v2 exige policy.source_sha256 (rechaza una policy v1)', () => {
    expect(() =>
      assembleReviewPack({
        ...makeAssembleInputV2(),
        policy: {
          status: PolicyStatus.Missing,
          symbols: SymbolsProvider.None,
          checks: [],
          rules: [],
          limits: { max_files: 80, max_diff_lines: 3000 },
        },
        packVersion: PackVersion.V2,
      }),
    ).toThrow(/source_sha256/);
  });

  it('v1 no lleva hashes de contenido ni en archivos ni en policy', () => {
    const pack = assembleReviewPack(makeAssembleInput());

    expect(pack.changed_files[0]).not.toHaveProperty('head_content_sha256');
    expect(pack.changed_files[0]).not.toHaveProperty('merge_base_content_sha256');
    expect(pack.policy).not.toHaveProperty('source_sha256');
  });

  it('v1 con datos v2 del caller queda congelado: quita source_sha256 y hashes y conserva el pack_hash', () => {
    const v1Hash = (assembleReviewPack(makeAssembleInput()) as ReviewPack).pack_hash;
    const packs = [
      assembleReviewPack({
        ...makeAssembleInputV2(),
        changedFiles: [makeFileV2('src/a.ts', 'a'.repeat(64), 'b'.repeat(64))],
      }),
      assembleReviewPack({
        ...makeAssembleInputV2(),
        changedFiles: [makeFileV2('src/a.ts', 'a'.repeat(64), 'b'.repeat(64))],
        packVersion: PackVersion.V1,
      }),
    ];

    for (const pack of packs) {
      expect(pack.pack_version).toBe(PackVersion.V1);
      expect(pack).not.toHaveProperty('source_hash');
      expect(pack.changed_files[0]).not.toHaveProperty('head_content_sha256');
      expect(pack.changed_files[0]).not.toHaveProperty('merge_base_content_sha256');
      expect(pack.policy).not.toHaveProperty('source_sha256');
      expect((pack as ReviewPack).pack_hash).toBe(v1Hash);
    }
  });
});

describe('truncado de archivos y diagnósticos limitados a los conservados (ARQ-12)', () => {
  function diag(path: string, fingerprint: string): Diagnostic {
    return {
      tool: 'eslint',
      rule_id: 'r',
      path,
      line: 1,
      severity: DiagnosticSeverity.Warning,
      message: 'm',
      fingerprint,
      exit_code: 1,
    };
  }

  it('descarta diagnósticos cuyo path quedó fuera de changed_files y cuadra kept + omitted = total', () => {
    const changedFiles = [makeFile('src/a.ts', 2, 1), makeFile('src/b.ts', 2, 1)];
    const pack = assembleReviewPack(
      makeAssembleInput({
        changedFiles,
        policy: {
          status: PolicyStatus.Valid,
          symbols: SymbolsProvider.None,
          checks: [],
          rules: [],
          limits: { max_files: 1, max_diff_lines: 3000 },
        },
        coverage: { analyzers: [{ tool: 'eslint', status: CoverageStatus.Ran }] },
        diagnostics: [diag('src/a.ts', 'f1'.repeat(32)), diag('src/b.ts', 'f2'.repeat(32))],
      }),
    ) as ReviewPack;

    expect(pack.changed_files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(pack.diagnostics.map((d) => d.path)).toEqual(['src/a.ts']);
    expect(pack.limits.truncated).toBe(true);
    expect(pack.limits.omitted).toEqual(['src/b.ts']);
    expect(pack.changed_files.length + pack.limits.omitted.length).toBe(changedFiles.length);
    expect(pack.coverage.analyzers).toEqual([{ tool: 'eslint', status: CoverageStatus.Ran }]);
  });

  it('sin truncado conserva los diagnósticos de todos los archivos cambiados', () => {
    const pack = assembleReviewPack(
      makeAssembleInput({
        changedFiles: [makeFile('src/a.ts', 2, 1), makeFile('src/b.ts', 2, 1)],
        diagnostics: [diag('src/a.ts', 'f1'.repeat(32)), diag('src/b.ts', 'f2'.repeat(32))],
      }),
    ) as ReviewPack;
    expect(pack.diagnostics.map((d) => d.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(pack.limits.truncated).toBe(false);
  });
});
