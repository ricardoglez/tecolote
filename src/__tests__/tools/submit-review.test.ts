import { describe, it, expect, vi } from 'vitest';
import { Client } from '../../client.js';
import { ReviewEvent, ReviewState } from '../../types/client.types.js';
import { NotFoundError } from '../../errors.js';
import { submitReview } from '../../tools/submit-review.js';
import {
  submitReviewInputSchema,
  type SubmitReviewPayload,
  SUBMIT_REVIEW_DESCRIPTION,
} from '../../types/tools/submit-review.types.js';

vi.mock('../../client.js', () => ({ Client: vi.fn() }));

const owner = 'octo';
const repo = 'test-repo';

function makeClient(methods: { submitReview?: ReturnType<typeof vi.fn> } = {}) {
  return {
    submitReview: methods.submitReview ?? vi.fn(),
  } as unknown as Client;
}

describe('submitReview', () => {
  it('approves a pull request', async () => {
    const client = makeClient({
      submitReview: vi.fn().mockResolvedValue({
        id: 1,
        state: 'APPROVED' as const,
        html_url: 'http://gitea.example.com/octo/test-repo/pulls/42',
      }),
    });

    const result = await submitReview(client, {
      owner,
      repo,
      number: 42,
      event: 'approve',
    });

    expect(client.submitReview).toHaveBeenCalledWith({
      owner,
      repo,
      number: 42,
      event: ReviewEvent.Approve,
      body: undefined,
      comments: undefined,
      commit_id: undefined,
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.id).toBe(1);
    expect(parsed.state).toBe('APPROVED');
  });

  it('requests changes with body', async () => {
    const client = makeClient({
      submitReview: vi.fn().mockResolvedValue({
        id: 2,
        state: 'REQUEST_CHANGES' as const,
        html_url: 'http://gitea.example.com/octo/test-repo/pulls/42',
      }),
    });

    const result = await submitReview(client, {
      owner,
      repo,
      number: 42,
      event: 'request_changes',
      body: 'Needs more tests',
    });

    expect(client.submitReview).toHaveBeenCalledWith({
      owner,
      repo,
      number: 42,
      event: ReviewEvent.RequestChanges,
      body: 'Needs more tests',
      comments: undefined,
      commit_id: undefined,
    });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.state).toBe('REQUEST_CHANGES');
  });

  it('submits a comment review with inline comments', async () => {
    const client = makeClient({
      submitReview: vi.fn().mockResolvedValue({
        id: 3,
        state: 'COMMENT' as const,
        html_url: 'http://gitea.example.com/octo/test-repo/pulls/42',
      }),
    });

    const result = await submitReview(client, {
      owner,
      repo,
      number: 42,
      event: 'comment',
      comments: [{ path: 'src/index.ts', body: 'Nice work', line: 10 }],
    });

    expect(client.submitReview).toHaveBeenCalledWith({
      owner,
      repo,
      number: 42,
      event: ReviewEvent.Comment,
      body: undefined,
      comments: [{ path: 'src/index.ts', body: 'Nice work', line: 10, old_line: undefined, commit_id: undefined }],
      commit_id: undefined,
    });

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.state).toBe('COMMENT');
    expect(parsed.comments).toBe(1);
  });

  it('submits a review with old_line comment', async () => {
    const client = makeClient({
      submitReview: vi.fn().mockResolvedValue({
        id: 4,
        state: 'COMMENT' as const,
        html_url: 'http://gitea.example.com/octo/test-repo/pulls/42',
      }),
    });

    const result = await submitReview(client, {
      owner,
      repo,
      number: 42,
      event: 'comment',
      comments: [{ path: 'src/old.ts', body: 'Old code', old_line: 8 }],
    });

    expect(client.submitReview).toHaveBeenCalledWith({
      owner,
      repo,
      number: 42,
      event: ReviewEvent.Comment,
      body: undefined,
      comments: [{ path: 'src/old.ts', body: 'Old code', line: undefined, old_line: 8, commit_id: undefined }],
      commit_id: undefined,
    });

    expect(result.isError).toBeUndefined();
  });

  it('translates API errors to tool errors for a non-existent PR', async () => {
    const client = makeClient({
      submitReview: vi.fn().mockRejectedValue(
        new NotFoundError('https://gitea.example.com/api/v1/repos/octo/test-repo/pulls/99/reviews'),
      ),
    });

    const result = await submitReview(client, {
      owner,
      repo,
      number: 99,
      event: 'approve',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/not found/i);
    expect(result.content[0].text).toContain('#99');
  });

  it('returns error for invalid event', async () => {
    const client = makeClient();

    const result = await submitReview(client, {
      owner,
      repo,
      number: 42,
      event: 'invalid' as any,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/invalid/i);
  });

  it('imprime un payload con exactamente id, state, html_url y comments', async () => {
    const client = makeClient({
      submitReview: vi.fn().mockResolvedValue({
        id: 5,
        state: ReviewState.Comment,
        html_url: 'http://gitea.example.com/octo/test-repo/pulls/42',
      }),
    });

    const result = await submitReview(client, {
      owner,
      repo,
      number: 42,
      event: 'comment',
      comments: [{ path: 'src/a.ts', body: 'x', line: 1 }],
    });

    const parsed = JSON.parse(result.content[0].text) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['comments', 'html_url', 'id', 'state']);
    expect(parsed.id).toBe(5);
    expect(parsed.state).toBe(ReviewState.Comment);
    expect(parsed.html_url).toBe('http://gitea.example.com/octo/test-repo/pulls/42');
    expect(parsed.comments).toBe(1);
  });

  it('SubmitReviewPayload cubre las cuatro llaves del payload', () => {
    // Aserción de tipos: si SubmitReviewPayload no declarara una de estas
    // llaves, la asignación a `Array<keyof SubmitReviewPayload>` no compilaría.
    const keys: Array<keyof SubmitReviewPayload> = ['id', 'state', 'html_url', 'comments'];
    expect(keys).toEqual(['id', 'state', 'html_url', 'comments']);
  });
});

describe('submitReviewInputSchema: ancla del comentario inline', () => {
  const base = { owner, repo, number: 42, event: 'comment' as const };

  it('rejects a comment without line and without old_line', () => {
    const result = submitReviewInputSchema.safeParse({
      ...base,
      comments: [{ path: 'src/a.ts', body: 'sin ancla' }],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues[0];
      expect(issue.message).toContain('src/a.ts');
      expect(issue.message).toMatch(/new_position or old_position/);
    }
  });

  it('names the offending comment when it is not the first one', () => {
    const result = submitReviewInputSchema.safeParse({
      ...base,
      comments: [
        { path: 'src/a.ts', body: 'ok', line: 3 },
        { path: 'src/b.ts', body: 'sin ancla' },
      ],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues[0];
      expect(issue.path).toEqual(['comments', 1]);
      expect(issue.message).toContain('src/b.ts');
    }
  });

  it('rejects line 0 because Gitea requires a positive position', () => {
    const result = submitReviewInputSchema.safeParse({
      ...base,
      comments: [{ path: 'src/a.ts', body: 'cero', line: 0 }],
    });

    expect(result.success).toBe(false);
  });

  it('accepts old_line only and line + old_line', () => {
    expect(
      submitReviewInputSchema.safeParse({
        ...base,
        comments: [{ path: 'src/a.ts', body: 'borrada', old_line: 8 }],
      }).success,
    ).toBe(true);

    expect(
      submitReviewInputSchema.safeParse({
        ...base,
        comments: [{ path: 'src/a.ts', body: 'movida', line: 12, old_line: 9 }],
      }).success,
    ).toBe(true);
  });

  it('accepts a review without comments', () => {
    expect(submitReviewInputSchema.safeParse({ ...base, body: 'sólo resumen' }).success).toBe(true);
  });
});

describe('submit_review description (F3 1.4)', () => {
  it('se declara primitiva de bajo nivel que no corre la gate', async () => {
    expect(SUBMIT_REVIEW_DESCRIPTION).toContain('Low-level primitive');
    expect(SUBMIT_REVIEW_DESCRIPTION).toContain('does NOT run the review gate');
    expect(SUBMIT_REVIEW_DESCRIPTION).toContain('publish_validated_review');
  });
});
