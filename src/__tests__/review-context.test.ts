import { describe, it, expect, vi } from 'vitest';
import { ReviewContext, withReviewLease } from '../review/context.js';
import { buildReviewPack } from '../review/pack.js';
import type { WorktreeContext, WorktreeOptions } from '../types/review.types.js';
import type { WithWorktree } from '../review/context.js';

const BASE = 'b'.repeat(40);

function makeFakeFactory() {
  const state = { clones: 0, cleans: 0, paths: [] as string[] };
  const withWorktree = vi.fn(
    async <T>(options: WorktreeOptions, fn: (ctx: WorktreeContext) => Promise<T>): Promise<T> => {
      state.clones += 1;
      const path = `/tmp/fake-${options.headSha.slice(0, 7)}-${state.clones}`;
      state.paths.push(path);
      const ctx: WorktreeContext = {
        path,
        baseSha: options.baseSha,
        headSha: options.headSha,
        mergeBase: BASE,
        cleanup: async () => {
          state.cleans += 1;
        },
      };
      try {
        return await fn(ctx);
      } finally {
        await ctx.cleanup();
      }
    },
  );
  return { state, withWorktree };
}

function acquireOptions(headSha: string) {
  return {
    owner: 'octo',
    repo: 'test-repo',
    headSha,
    worktree: { source: 'https://example.invalid/octo/test-repo.git', baseSha: BASE, headSha, prNumber: 7 },
  };
}

describe('ReviewContext (F5 1.5, D5)', () => {
  it('dos llamadas concurrentes para el mismo head comparten un solo clon y el mismo worktree', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });

    const [a, b] = await Promise.all([
      context.acquire(acquireOptions('a'.repeat(40))),
      context.acquire(acquireOptions('a'.repeat(40))),
    ]);

    expect(state.clones).toBe(1);
    expect(a.worktree).toBe(b.worktree);
    expect(a.worktree.path).toBe(b.worktree.path);

    // Un lease suelto mientras el otro sigue vivo no limpia el worktree.
    await a.dispose();
    expect(state.cleans).toBe(0);

    await b.dispose();
    expect(state.cleans).toBe(1);
  });

  it('pack + validate en una corrida: adquisiciones anidadas del mismo head ⇒ un clon', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });

    const outer = await context.acquire(acquireOptions('c'.repeat(40)));
    const inner = await context.acquire(acquireOptions('c'.repeat(40)));
    expect(inner.worktree).toBe(outer.worktree);
    expect(state.clones).toBe(1);
    await inner.dispose();
    await outer.dispose();
    expect(state.cleans).toBe(1);
  });

  it('dispose del lease es idempotente y el segundo dispose es no-op', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });

    const lease = await context.acquire(acquireOptions('d'.repeat(40)));
    await lease.dispose();
    await lease.dispose();
    expect(state.cleans).toBe(1);
  });

  it('heads distintos no comparten worktree', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });

    const h1 = '1'.repeat(40);
    const h2 = '2'.repeat(40);
    const [a, b] = await Promise.all([
      context.acquire(acquireOptions(h1)),
      context.acquire(acquireOptions(h2)),
    ]);

    expect(state.clones).toBe(2);
    expect(a.worktree.path).not.toBe(b.worktree.path);
    expect(a.worktree.headSha).toBe(h1);
    expect(b.worktree.headSha).toBe(h2);
    await a.dispose();
    await b.dispose();
    expect(state.cleans).toBe(2);
  });

  it('si el clon falla, el error llega a los llamadores y un acquire posterior reintenta', async () => {
    let attempts = 0;
    const withWorktree = vi.fn(async () => {
      attempts += 1;
      throw new Error(`clone failed #${attempts}`);
    });
    const context = new ReviewContext({ withWorktree: withWorktree as never });

    await expect(context.acquire(acquireOptions('e'.repeat(40)))).rejects.toThrow(/clone failed #1/);
    await expect(context.acquire(acquireOptions('e'.repeat(40)))).rejects.toThrow(/clone failed #2/);
    expect(attempts).toBe(2);
  });

  it('withReviewLease libera el lease en finally cuando el callback lanza', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });

    await expect(
      withReviewLease(context, acquireOptions('f'.repeat(40)), async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(state.clones).toBe(1);
    expect(state.cleans).toBe(1);
  });

  it('context.dispose() suelta todas las entradas pendientes (idempotente)', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });

    await context.acquire(acquireOptions('g'.repeat(40)));
    await context.dispose();
    expect(state.cleans).toBe(1);
    await context.dispose();
    expect(state.cleans).toBe(1);
  });

  it('un fallo de cleanup en el finally de withWorktree no se traga: sale por dispose() (review 367 F-1)', async () => {
    const withWorktree = vi.fn(async <T>(options: WorktreeOptions, fn: (ctx: WorktreeContext) => Promise<T>): Promise<T> => {
      const ctx: WorktreeContext = {
        path: '/tmp/fake-cleanup-fail',
        baseSha: options.baseSha,
        headSha: options.headSha,
        mergeBase: BASE,
        cleanup: async () => {
          throw new Error('cleanup boom');
        },
      };
      try {
        return await fn(ctx);
      } finally {
        await ctx.cleanup();
      }
    });
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });
    const lease = await context.acquire(acquireOptions('h'.repeat(40)));
    await expect(lease.dispose()).rejects.toThrow('cleanup boom');
  });

  it('mismo head con distinto baseSha no comparte worktree (la clave incluye baseSha, review 367 F-3)', async () => {
    const { state, withWorktree } = makeFakeFactory();
    const context = new ReviewContext({ withWorktree: withWorktree as unknown as WithWorktree });
    const head = 'i'.repeat(40);
    const optsA = acquireOptions(head);
    const optsB = acquireOptions(head);
    optsB.worktree = { ...optsB.worktree, baseSha: '9'.repeat(40) };
    const a = await context.acquire(optsA);
    const b = await context.acquire(optsB);
    expect(a.worktree).not.toBe(b.worktree);
    expect(state.clones).toBe(2);
    await a.dispose();
    await b.dispose();
  });

  it('buildReviewPack exige repo en formato owner/repo (review 367 F-5)', async () => {
    await expect(
      buildReviewPack({
        source: 'https://example.invalid/x.git',
        repo: 'sin-slash',
        prNumber: 1,
        baseSha: BASE,
        headSha: 'j'.repeat(40),
        ci: { state: 'success', total_count: 0, statuses: [] },
      } as never),
    ).rejects.toThrow(/owner\/repo/);
  });
});
