import { describe, it, expect } from 'vitest';
import {
  PackVersion,
  ReviewSchemaVersion,
  ChangedFileStatus,
  CoverageStatus,
  CiState,
  PolicyStatus,
  SymbolsStatus,
  RequirementSection,
  CommandStatus,
  SymbolsProvider,
  DEFAULT_PACK_LIMITS,
} from '../types/review.types.js';
describe('review types (enums cerrados)', () => {
  it('expone las versiones de pack soportadas', () => {
    expect(PackVersion.V1).toBe('v1');
    expect(PackVersion.V2).toBe('v2');
  });

  it('expone las versiones de esquema de Review soportadas', () => {
    expect(ReviewSchemaVersion.V1).toBe('1');
    expect(ReviewSchemaVersion.V2).toBe('2');
  });

  it('fija los estados de archivo del diff', () => {
    expect(ChangedFileStatus).toEqual({
      Added: 'added',
      Modified: 'modified',
      Deleted: 'deleted',
      Renamed: 'renamed',
      Copied: 'copied',
    });
  });

  it('fija los estados de coverage', () => {
    expect(Object.values(CoverageStatus).sort()).toEqual(
      ['ran', 'skipped', 'unavailable', 'timed_out', 'parse_failed'].sort(),
    );
  });

  it('fija los estados de CI', () => {
    expect(Object.values(CiState).sort()).toEqual(
      ['success', 'pending', 'failure', 'error', 'no_checks', 'unavailable'].sort(),
    );
  });

  it('fija los estados de policy y symbols', () => {
    expect(Object.values(PolicyStatus).sort()).toEqual(['valid', 'missing', 'invalid'].sort());
    expect(Object.values(SymbolsStatus).sort()).toEqual(['skipped', 'unavailable', 'ok'].sort());
  });

  it('fija las secciones de requirement y el estado de comando', () => {
    expect(Object.values(RequirementSection).sort()).toEqual(
      ['ADDED', 'MODIFIED', 'REMOVED', 'MASTER'].sort(),
    );
    expect(Object.values(CommandStatus).sort()).toEqual(
      ['ran', 'unavailable', 'skipped'].sort(),
    );
  });

  it('fija los proveedores de símbolos', () => {
    expect(SymbolsProvider.None).toBe('none');
    expect(SymbolsProvider.Codegraph).toBe('codegraph');
  });

  it('expone los defaults seguros de límites', () => {
    expect(DEFAULT_PACK_LIMITS).toEqual({ max_files: 80, max_diff_lines: 3000 });
  });
});
