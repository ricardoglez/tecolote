import { describe, it, expect } from 'vitest';
import { NotFoundError } from '../errors.js';
import { buildCiSnapshot, ciUnavailable } from '../review/ci.js';
import { CiState } from '../types/review.types.js';
import type { CombinedStatusResponse } from '../types/client.types.js';

describe('buildCiSnapshot', () => {
  it('normaliza un check success con una entry', () => {
    const response: CombinedStatusResponse = {
      sha: 'abc',
      state: 'success',
      total_count: 1,
      statuses: [
        { context: 'ci / tests', status: 'success', description: 'ok', target_url: 'https://x' },
      ],
    };

    expect(buildCiSnapshot(response)).toEqual({
      state: CiState.Success,
      total_count: 1,
      statuses: [
        { context: 'ci / tests', status: 'success', description: 'ok', target_url: 'https://x' },
      ],
    });
  });

  it('pending con total_count 0 y statuses null ⇒ no_checks', () => {
    const response: CombinedStatusResponse = {
      sha: 'abc',
      state: 'pending',
      total_count: 0,
      statuses: null,
    };

    expect(buildCiSnapshot(response)).toEqual({
      state: CiState.NoChecks,
      total_count: 0,
      statuses: [],
    });
  });

  it('statuses null aunque total_count > 0 ⇒ no_checks (nunca success)', () => {
    const response = {
      sha: 'abc',
      state: 'success',
      total_count: 3,
      statuses: null,
    } as unknown as CombinedStatusResponse;

    const snapshot = buildCiSnapshot(response);
    expect(snapshot.state).toBe(CiState.NoChecks);
    expect(snapshot.total_count).toBe(0);
    expect(snapshot.statuses).toEqual([]);
  });

  it('normaliza failure, error y pending', () => {
    const base = {
      sha: 'abc',
      total_count: 1,
      statuses: [{ context: 'c', status: 'x', description: 'd', target_url: '' }],
    };

    expect(buildCiSnapshot({ ...base, state: 'failure' }).state).toBe(CiState.Failure);
    expect(buildCiSnapshot({ ...base, state: 'error' }).state).toBe(CiState.Error);
    expect(buildCiSnapshot({ ...base, state: 'pending' }).state).toBe(CiState.Pending);
  });

  it('trata un state desconocido como error (conservador)', () => {
    const response = {
      sha: 'abc',
      state: 'warning',
      total_count: 1,
      statuses: [{ context: 'c', status: 'x', description: 'd', target_url: '' }],
    } as unknown as CombinedStatusResponse;

    expect(buildCiSnapshot(response).state).toBe(CiState.Error);
  });

  it('null/undefined ⇒ no_checks', () => {
    expect(buildCiSnapshot(null)).toEqual({ state: CiState.NoChecks, total_count: 0, statuses: [] });
    expect(buildCiSnapshot(undefined)).toEqual({ state: CiState.NoChecks, total_count: 0, statuses: [] });
  });

  it('convierte campos de status a strings seguras', () => {
    const response = {
      sha: 'abc',
      state: 'success',
      total_count: 1,
      statuses: [{ context: 123, status: null, description: undefined, target_url: null }],
    } as unknown as CombinedStatusResponse;

    expect(buildCiSnapshot(response).statuses).toEqual([
      { context: '123', status: '', description: '', target_url: '' },
    ]);
  });
});

describe('ciUnavailable', () => {
  it('incluye status/código/mensaje de un error tipado', () => {
    const ci = ciUnavailable(new NotFoundError('https://gitea.example.com/api/v1/repos/o/r/commits/x/status'));

    expect(ci.state).toBe(CiState.Unavailable);
    expect(ci.total_count).toBe(0);
    expect(ci.statuses).toEqual([]);
    expect(ci.error).toContain('404');
    expect(ci.error).toContain('not-found');
  });

  it('maneja errores desconocidos (Error)', () => {
    const ci = ciUnavailable(new Error('network down'));
    expect(ci.state).toBe(CiState.Unavailable);
    expect(ci.error).toContain('network down');
  });

  it('maneja valores no-Error', () => {
    const ci = ciUnavailable('some failure');
    expect(ci.state).toBe(CiState.Unavailable);
    expect(ci.error).toBe('some failure');
  });
});
