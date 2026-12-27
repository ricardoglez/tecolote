import { describe, it, expect } from 'vitest';
import { ValidationError } from '../errors.js';
import { computeVerdict } from '../review/gate.js';
import { ReviewSeverity, VerdictEvent, VerdictValue } from '../types/review.types.js';

const AUTHOR = 'octo';
const PUBLISHER = 'tecolote-review';

function severities(...values: ReviewSeverity[]): { severity: ReviewSeverity }[] {
  return values.map((severity) => ({ severity }));
}

describe('computeVerdict', () => {
  it('≥1 blocker y autor != publisher ⇒ changes_required + request_changes', () => {
    expect(computeVerdict(severities(ReviewSeverity.Blocker), AUTHOR, PUBLISHER)).toEqual({
      value: VerdictValue.ChangesRequired,
      event: VerdictEvent.RequestChanges,
      reasons: ['blocker: 1'],
    });
  });

  it('≥1 blocker y autor == publisher ⇒ changes_required + comment', () => {
    expect(computeVerdict(severities(ReviewSeverity.Blocker), PUBLISHER, PUBLISHER)).toEqual({
      value: VerdictValue.ChangesRequired,
      event: VerdictEvent.Comment,
      reasons: ['blocker: 1'],
    });
  });

  it('sin blockers y ≥1 important ⇒ looks_good_with_notes + comment', () => {
    expect(
      computeVerdict(severities(ReviewSeverity.Important, ReviewSeverity.Nit), AUTHOR, PUBLISHER),
    ).toEqual({
      value: VerdictValue.LooksGoodWithNotes,
      event: VerdictEvent.Comment,
      reasons: ['important: 1'],
    });
  });

  it('sólo nit ⇒ looks_good + comment', () => {
    expect(computeVerdict(severities(ReviewSeverity.Nit), AUTHOR, PUBLISHER)).toEqual({
      value: VerdictValue.LooksGood,
      event: VerdictEvent.Comment,
      reasons: [],
    });
  });

  it('vacío ⇒ looks_good + comment', () => {
    expect(computeVerdict([], AUTHOR, PUBLISHER)).toEqual({
      value: VerdictValue.LooksGood,
      event: VerdictEvent.Comment,
      reasons: [],
    });
  });

  it('cuenta múltiples blockers/important de forma determinista', () => {
    expect(
      computeVerdict(
        severities(ReviewSeverity.Blocker, ReviewSeverity.Blocker, ReviewSeverity.Nit),
        AUTHOR,
        PUBLISHER,
      ),
    ).toEqual({
      value: VerdictValue.ChangesRequired,
      event: VerdictEvent.RequestChanges,
      reasons: ['blocker: 2'],
    });
  });

  it('nunca devuelve approve', () => {
    const verdict = computeVerdict(severities(ReviewSeverity.Blocker), AUTHOR, PUBLISHER);
    expect(verdict.event).not.toBe('approve');
    expect(verdict.value).not.toBe('approve');
    expect(Object.values(VerdictEvent)).not.toContain('approve');
  });

  it('severidad desconocida ⇒ ValidationError nombrando severity', () => {
    const invalid = [{ severity: 'critical' as unknown as ReviewSeverity }];
    expect(() => computeVerdict(invalid, AUTHOR, PUBLISHER)).toThrowError(ValidationError);
    expect(() => computeVerdict(invalid, AUTHOR, PUBLISHER)).toThrow(/severity/);
    expect(() => computeVerdict(invalid, AUTHOR, PUBLISHER)).toThrow(/critical/);
  });

  it('no muta el input', () => {
    const input = severities(ReviewSeverity.Blocker, ReviewSeverity.Nit);
    const snapshot = JSON.stringify(input);
    computeVerdict(input, AUTHOR, PUBLISHER);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
