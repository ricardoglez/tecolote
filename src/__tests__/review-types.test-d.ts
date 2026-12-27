import { describe, it, expectTypeOf } from 'vitest';
import { assembleReviewPack } from '../review/pack.js';
import {
  CiState,
  CommandStatus,
  PackVersion,
  PolicyStatus,
  ReviewSchemaVersion,
  SymbolsProvider,
} from '../types/review.types.js';
import type {
  AssembleReviewPackInput,
  ChangedFileContentHashes,
  ChangedFileV2,
  ReviewPack,
  ReviewPolicyV2,
  ReviewPackV2,
  EvidenceV2,
  FindingV2,
  ReviewV2,
  SourceHashInput,
} from '../types/review.types.js';

/** `true` si `K` es una propiedad de `T`; `false` si no lo es. */
type HasKey<T, K extends string> = K extends keyof T ? true : false;

describe('review types v2 (contratos de tipos)', () => {
  it('ChangedFileV2 agrega los hashes de contenido nullable', () => {
    expectTypeOf<ChangedFileV2['head_content_sha256']>().toEqualTypeOf<string | null>();
    expectTypeOf<ChangedFileV2['merge_base_content_sha256']>().toEqualTypeOf<string | null>();
  });

  it('ReviewPolicyV2 agrega source_sha256 nullable', () => {
    expectTypeOf<ReviewPolicyV2['source_sha256']>().toEqualTypeOf<string | null>();
  });

  it('ReviewPackV2 usa versión v2, hashes string y archivos/policy v2, sin pack_hash', () => {
    expectTypeOf<ReviewPackV2['source_hash']>().toEqualTypeOf<string>();
    expectTypeOf<ReviewPackV2['evidence_hash']>().toEqualTypeOf<string>();
    expectTypeOf<ReviewPackV2['pack_version']>().toEqualTypeOf<PackVersion.V2>();
    expectTypeOf<ReviewPackV2['changed_files']>().toEqualTypeOf<ChangedFileV2[]>();
    expectTypeOf<ReviewPackV2['policy']>().toEqualTypeOf<ReviewPolicyV2>();
    expectTypeOf<HasKey<ReviewPackV2, 'pack_hash'>>().toEqualTypeOf<false>();
  });

  it('EvidenceV2 exige side new | old', () => {
    expectTypeOf<EvidenceV2['side']>().toEqualTypeOf<'new' | 'old'>();
  });

  it('FindingV2 usa evidencia v2 y diagnostic_fingerprint opcional', () => {
    expectTypeOf<FindingV2['evidence']>().toEqualTypeOf<EvidenceV2[]>();
    expectTypeOf<FindingV2['diagnostic_fingerprint']>().toEqualTypeOf<string | undefined>();
  });

  it('ReviewV2 usa esquema v2, hashes string y findings v2, sin verdict ni pack_hash', () => {
    expectTypeOf<ReviewV2['schema_version']>().toEqualTypeOf<ReviewSchemaVersion.V2>();
    expectTypeOf<ReviewV2['source_hash']>().toEqualTypeOf<string>();
    expectTypeOf<ReviewV2['evidence_hash']>().toEqualTypeOf<string>();
    expectTypeOf<ReviewV2['findings']>().toEqualTypeOf<FindingV2[]>();
    expectTypeOf<HasKey<ReviewV2, 'verdict'>>().toEqualTypeOf<false>();
    expectTypeOf<HasKey<ReviewV2, 'pack_hash'>>().toEqualTypeOf<false>();
  });

  it('SourceHashInput v2 usa archivos v2 y policy v2 (con source_sha256)', () => {
    expectTypeOf<SourceHashInput['changed_files']>().toEqualTypeOf<ChangedFileV2[]>();
    expectTypeOf<SourceHashInput['policy']>().toEqualTypeOf<ReviewPolicyV2>();
  });

  it('ChangedFileContentHashes lleva path y los dos hashes nullable', () => {
    expectTypeOf<ChangedFileContentHashes['path']>().toEqualTypeOf<string>();
    expectTypeOf<ChangedFileContentHashes['head_content_sha256']>().toEqualTypeOf<string | null>();
    expectTypeOf<ChangedFileContentHashes['merge_base_content_sha256']>().toEqualTypeOf<string | null>();
  });

  it('AssembleReviewPackInput acepta contentHashes opcional y policy v1 o v2', () => {
    expectTypeOf<AssembleReviewPackInput['contentHashes']>().toEqualTypeOf<
      ChangedFileContentHashes[] | undefined
    >();
  });
});

describe('assembleReviewPack (packVersion → tipo de retorno)', () => {
  const fixture: AssembleReviewPackInput = {
    repo: 'octo/test-repo',
    prNumber: 7,
    baseSha: 'b'.repeat(40),
    headSha: 'h'.repeat(40),
    mergeBase: 'm'.repeat(40),
    changedFiles: [],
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
  };
  const baseFixture: Omit<AssembleReviewPackInput, 'packVersion'> = fixture;

  it('sin packVersion o con el literal V1 → ReviewPack', () => {
    expectTypeOf(assembleReviewPack(baseFixture)).toEqualTypeOf<ReviewPack>();
    expectTypeOf(
      assembleReviewPack({ ...baseFixture, packVersion: PackVersion.V1 }),
    ).toEqualTypeOf<ReviewPack>();
  });

  it('con el literal V2 → ReviewPackV2', () => {
    expectTypeOf(assembleReviewPack({ ...baseFixture, packVersion: PackVersion.V2 })).toEqualTypeOf<ReviewPackV2>();
  });

  it('con packVersion variable (PackVersion o PackVersion | undefined) → ReviewPack | ReviewPackV2', () => {
    const version = PackVersion.V1 as PackVersion;
    const versionOrUndefined: PackVersion | undefined = undefined;
    expectTypeOf(
      assembleReviewPack({ ...baseFixture, packVersion: version }),
    ).toEqualTypeOf<ReviewPack | ReviewPackV2>();
    expectTypeOf(
      assembleReviewPack({ ...baseFixture, packVersion: versionOrUndefined }),
    ).toEqualTypeOf<ReviewPack | ReviewPackV2>();
  });
});
