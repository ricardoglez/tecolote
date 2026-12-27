import type {
  ReviewContextAcquireOptions,
  ReviewContextLike,
  ReviewLease,
  WithWorktree,
  WorktreeContext,
  WorktreeOptions,
} from '../types/review.types.js';
import { withWorktree } from './worktree.js';

interface Entry {
  worktree: Promise<WorktreeContext>;
  releaseLease: () => void;
  done: Promise<void>;
  leases: number;
}

/**
 * Contexto compartido de worktrees por `(owner, repo, head_sha, base_sha)`
 * dentro del proceso (F5 1.5, ARQ-13 parcial; la base entra en la clave para
 * que un PR retargeteado no reutilice un merge-base viejo):
 *
 * - **Singleflight**: concurrentes para la misma clave esperan la MISMA
 *   promesa de `withWorktree`; el repositorio se clona una sola vez.
 * - **Leases**: cada llamador recibe un lease; `lease.dispose()` es
 *   idempotente y sólo el último lease liberado resuelve la compuerta que deja
 *   que `withWorktree` limpie el directorio (siempre en su `finally`).
 * - **Claves distintas** (`head_sha` o `base_sha` distintos) ⇒ entries
 *   distintos, cada uno con su worktree; nunca se mezcla un checkout con otro
 *   head ni un merge-base con otra base.
 * - **Fallo**: si `withWorktree` rechaza, la entrada se descarta y el error
 *   llega a los llamadores; un acquire posterior reintenta el clon.
 */
export class ReviewContext implements ReviewContextLike {
  private readonly entries = new Map<string, Entry>();
  private readonly run: WithWorktree;

  constructor(deps: { withWorktree?: WithWorktree } = {}) {
    this.run = deps.withWorktree ?? withWorktree;
  }

  /** Clave de singleflight: incluye `baseSha` (un PR retargeteado no mezcla merge-base). */
  private static keyOf(options: ReviewContextAcquireOptions): string {
    return `${options.owner}/${options.repo}@${options.headSha}@${options.worktree.baseSha}`;
  }

  async acquire(options: ReviewContextAcquireOptions): Promise<ReviewLease> {
    const key = ReviewContext.keyOf(options);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = this.startEntry(key, options.worktree);
    }
    const current = entry;
    current.leases += 1;

    let worktree: WorktreeContext;
    try {
      worktree = await current.worktree;
    } catch (error) {
      current.leases -= 1;
      if (current.leases <= 0 && this.entries.get(key) === current) {
        this.entries.delete(key);
      }
      throw error;
    }

    let released = false;
    return {
      worktree,
      dispose: async () => {
        if (released) {
          return;
        }
        released = true;
        current.leases -= 1;
        if (current.leases > 0) {
          return;
        }
        if (this.entries.get(key) === current) {
          this.entries.delete(key);
        }
        current.releaseLease();
        await current.done;
      },
    };
  }

  /** Suelta todas las entradas y espera la limpieza de sus worktrees (idempotente). */
  async dispose(): Promise<void> {
    const entries = [...this.entries.entries()];
    this.entries.clear();
    for (const [, entry] of entries) {
      entry.releaseLease();
    }
    await Promise.all(entries.map(([, entry]) => entry.done));
  }

  private startEntry(key: string, worktreeOptions: WorktreeOptions): Entry {
    let resolveWorktree!: (ctx: WorktreeContext) => void;
    let rejectWorktree!: (error: unknown) => void;
    const worktree = new Promise<WorktreeContext>((resolve, reject) => {
      resolveWorktree = resolve;
      rejectWorktree = reject;
    });
    let releaseLease!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLease = resolve;
    });
    const entry: Entry = { worktree, releaseLease, done: Promise.resolve(), leases: 0 };

    let settled = false;
    entry.done = this.run(worktreeOptions, async (ctx) => {
      settled = true;
      resolveWorktree(ctx);
      await gate;
    }).then(
      () => undefined,
      (error: unknown) => {
        if (!settled) {
          // Falló antes de resolver el worktree: el error va a los llamadores
          // de `acquire` y la entrada se descarta para permitir reintento.
          rejectWorktree(error);
          if (this.entries.get(key) === entry) {
            this.entries.delete(key);
          }
          return;
        }
        // Falló después de resolver (p. ej. `cleanup()` en el finally de
        // `withWorktree`): no se traga — `entry.done` rechaza y `dispose()` lo propaga.
        throw error;
      },
    );

    this.entries.set(key, entry);
    return entry;
  }
}

/** Contexto por defecto del proceso (compartido por tools y pipeline). */
export const defaultReviewContext = new ReviewContext();


/** Ejecuta `fn` con un worktree adquirido por `context` y libera el lease en `finally`. */
export async function withReviewLease<T>(
  context: ReviewContextLike,
  options: ReviewContextAcquireOptions,
  fn: (ctx: WorktreeContext) => Promise<T>,
): Promise<T> {
  const lease = await context.acquire(options);
  try {
    return await fn(lease.worktree);
  } finally {
    await lease.dispose();
  }
}
