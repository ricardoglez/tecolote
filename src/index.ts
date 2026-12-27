#!/usr/bin/env node
import { isMainModule } from './main-module.js';
import { Server } from '@modelcontextprotocol/sdk/server';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { Client } from './client.js';
import { createDurablePublicationStore, createPublicationStore } from './review/publication-store.js';
import type { PublicationStore } from './types/review.types.js';
import { ValidationError } from './errors.js';
import { PACKAGE_VERSION } from './version.js';
import { ok, asToolError } from './tools/tool-error.js';
import { listPrs } from './tools/list-prs.js';
import {
  LIST_PRS_NAME,
  LIST_PRS_DESCRIPTION,
  listPrsInputSchema,
  listPrsInputJsonSchema,
  type ListPrsArgs,
} from './types/tools/list-prs.types.js';
import { getPr } from './tools/get-pr.js';
import {
  GET_PR_NAME,
  GET_PR_DESCRIPTION,
  getPrInputSchema,
  getPrInputJsonSchema,
  type GetPrArgs,
} from './types/tools/get-pr.types.js';
import { getPrDiff } from './tools/get-pr-diff.js';
import {
  GET_PR_DIFF_NAME,
  GET_PR_DIFF_DESCRIPTION,
  getPrDiffInputSchema,
  getPrDiffInputJsonSchema,
  type GetPrDiffArgs,
} from './types/tools/get-pr-diff.types.js';
import { getCommitStatus } from './tools/get-commit-status.js';
import {
  GET_COMMIT_STATUS_NAME,
  GET_COMMIT_STATUS_DESCRIPTION,
  getCommitStatusInputSchema,
  getCommitStatusInputJsonSchema,
  type GetCommitStatusArgs,
} from './types/tools/commit-status.types.js';
import { getReviewPack } from './tools/get-review-pack.js';
import {
  GET_REVIEW_PACK_NAME,
  GET_REVIEW_PACK_DESCRIPTION,
  getReviewPackInputSchema,
  getReviewPackInputJsonSchema,
  type GetReviewPackArgs,
} from './types/tools/get-review-pack.types.js';
import { getReviewEvidence } from './tools/get-review-evidence.js';
import {
  GET_REVIEW_EVIDENCE_NAME,
  GET_REVIEW_EVIDENCE_DESCRIPTION,
  getReviewEvidenceInputSchema,
  getReviewEvidenceInputJsonSchema,
  type GetReviewEvidenceArgs,
} from './types/tools/get-review-evidence.types.js';
import { getCachedReview } from './tools/get-cached-review.js';
import {
  GET_CACHED_REVIEW_NAME,
  GET_CACHED_REVIEW_DESCRIPTION,
  getCachedReviewInputSchema,
  getCachedReviewInputJsonSchema,
  type GetCachedReviewArgs,
} from './types/tools/get-cached-review.types.js';
import { validateReviewTool } from './tools/validate-review.js';
import {
  VALIDATE_REVIEW_NAME,
  VALIDATE_REVIEW_DESCRIPTION,
  validateReviewInputSchema,
  validateReviewInputJsonSchema,
  type ValidateReviewArgs,
} from './types/tools/validate-review.types.js';
import { publishValidatedReview } from './tools/publish-validated-review.js';
import {
  PUBLISH_VALIDATED_REVIEW_NAME,
  PUBLISH_VALIDATED_REVIEW_DESCRIPTION,
  publishValidatedReviewInputSchema,
  publishValidatedReviewInputJsonSchema,
  type PublishValidatedReviewArgs,
} from './types/tools/publish-validated-review.types.js';
import { createPr } from './tools/create-pr.js';
import {
  CREATE_PR_NAME,
  CREATE_PR_DESCRIPTION,
  createPrInputSchema,
  createPrInputJsonSchema,
  type CreatePrArgs,
} from './types/tools/create-pr.types.js';
import { updatePr } from './tools/update-pr.js';
import {
  UPDATE_PR_NAME,
  UPDATE_PR_DESCRIPTION,
  updatePrInputSchema,
  updatePrInputJsonSchema,
  type UpdatePrArgs,
} from './types/tools/update-pr.types.js';
import { commentPr } from './tools/comment-pr.js';
import {
  COMMENT_PR_NAME,
  COMMENT_PR_DESCRIPTION,
  commentPrInputSchema,
  commentPrInputJsonSchema,
  type CommentPrArgs,
} from './types/tools/comment-pr.types.js';
import { inlineComment } from './tools/inline-comment.js';
import {
  INLINE_COMMENT_NAME,
  INLINE_COMMENT_DESCRIPTION,
  inlineCommentInputSchema,
  inlineCommentInputJsonSchema,
  type InlineCommentArgs,
} from './types/tools/inline-comment.types.js';
import { inlineSuggestion } from './tools/inline-suggestion.js';
import {
  INLINE_SUGGESTION_NAME,
  INLINE_SUGGESTION_DESCRIPTION,
  inlineSuggestionInputSchema,
  inlineSuggestionInputJsonSchema,
  type InlineSuggestionArgs,
} from './types/tools/inline-suggestion.types.js';
import { approvePr } from './tools/approve-pr.js';
import {
  APPROVE_PR_NAME,
  APPROVE_PR_DESCRIPTION,
  approvePrInputSchema,
  approvePrInputJsonSchema,
  type ApprovePrArgs,
} from './types/tools/approve-pr.types.js';
import { rejectPr } from './tools/reject-pr.js';
import {
  REJECT_PR_NAME,
  REJECT_PR_DESCRIPTION,
  rejectPrInputSchema,
  rejectPrInputJsonSchema,
  type RejectPrArgs,
} from './types/tools/reject-pr.types.js';
import { submitReview } from './tools/submit-review.js';
import {
  SUBMIT_REVIEW_NAME,
  SUBMIT_REVIEW_DESCRIPTION,
  submitReviewInputSchema,
  submitReviewInputJsonSchema,
  type SubmitReviewArgs,
} from './types/tools/submit-review.types.js';
import type { ToolDefinition } from './types/tool-registry.types.js';
import { resolveComment } from './tools/resolve-comment.js';
import { unresolveComment } from './tools/unresolve-comment.js';
import {
  RESOLVE_COMMENT_NAME,
  RESOLVE_COMMENT_DESCRIPTION,
  UNRESOLVE_COMMENT_NAME,
  UNRESOLVE_COMMENT_DESCRIPTION,
  commentThreadSchema,
  commentThreadInputJsonSchema,
  type CommentThreadArgs,
} from './types/tools/comment-thread.types.js';
import { listReviewComments } from './tools/list-review-comments.js';
import { replyComment } from './tools/reply-comment.js';
import {
  LIST_REVIEW_COMMENTS_NAME,
  LIST_REVIEW_COMMENTS_DESCRIPTION,
  REPLY_COMMENT_NAME,
  REPLY_COMMENT_DESCRIPTION,
  listReviewCommentsInputSchema,
  listReviewCommentsInputJsonSchema,
  replyCommentInputSchema,
  replyCommentInputJsonSchema,
  type ListReviewCommentsArgs,
  type ReplyCommentArgs,
} from './types/tools/review-threads.types.js';

let publicationStore: PublicationStore | undefined;

/**
 * Tienda de publicaciones del proceso (F6 T6.1): durable si
 * `TECOLOTE_PUBLICATION_STORE` apunta a un archivo; sin la variable (o vacía)
 * sigue en memoria. La resolución de env vive sólo aquí, en el composition root.
 */
export function resolvePublicationStore(env: NodeJS.ProcessEnv = process.env): PublicationStore {
  const filePath = env.TECOLOTE_PUBLICATION_STORE;
  if (filePath === undefined || filePath.trim() === '') {
    return createPublicationStore();
  }
  return createDurablePublicationStore({ filePath: filePath.trim() });
}

/** Instancia memoizada por proceso para los handlers de las tools. */
function getPublicationStore(): PublicationStore {
  if (publicationStore === undefined) {
    publicationStore = resolvePublicationStore();
  }
  return publicationStore;
}

const tools: ToolDefinition[] = [
  {
    name: LIST_PRS_NAME,
    description: LIST_PRS_DESCRIPTION,
    inputSchema: listPrsInputSchema,
    inputJsonSchema: listPrsInputJsonSchema,
    handler: (client, args) => listPrs(client, args as ListPrsArgs) as Promise<CallToolResult>,
  },
  {
    name: GET_PR_NAME,
    description: GET_PR_DESCRIPTION,
    inputSchema: getPrInputSchema,
    inputJsonSchema: getPrInputJsonSchema,
    handler: (client, args) => getPr(client, args as GetPrArgs) as Promise<CallToolResult>,
  },
  {
    name: GET_PR_DIFF_NAME,
    description: GET_PR_DIFF_DESCRIPTION,
    inputSchema: getPrDiffInputSchema,
    inputJsonSchema: getPrDiffInputJsonSchema,
    handler: (client, args) => getPrDiff(client, args as GetPrDiffArgs) as Promise<CallToolResult>,
  },
  {
    name: GET_COMMIT_STATUS_NAME,
    description: GET_COMMIT_STATUS_DESCRIPTION,
    inputSchema: getCommitStatusInputSchema,
    inputJsonSchema: getCommitStatusInputJsonSchema,
    handler: (client, args) => getCommitStatus(client, args as GetCommitStatusArgs) as Promise<CallToolResult>,
  },
  {
    name: GET_REVIEW_PACK_NAME,
    description: GET_REVIEW_PACK_DESCRIPTION,
    inputSchema: getReviewPackInputSchema,
    inputJsonSchema: getReviewPackInputJsonSchema,
    handler: (client, args) =>
      getReviewPack(client, args as GetReviewPackArgs, {
        token: process.env.GITEA_TOKEN,
        env: process.env,
      }) as Promise<CallToolResult>,
  },
  {
    name: GET_REVIEW_EVIDENCE_NAME,
    description: GET_REVIEW_EVIDENCE_DESCRIPTION,
    inputSchema: getReviewEvidenceInputSchema,
    inputJsonSchema: getReviewEvidenceInputJsonSchema,
    handler: (client, args) =>
      getReviewEvidence(client, args as GetReviewEvidenceArgs, {
        token: process.env.GITEA_TOKEN,
        env: process.env,
      }) as Promise<CallToolResult>,
  },
  {
    name: GET_CACHED_REVIEW_NAME,
    description: GET_CACHED_REVIEW_DESCRIPTION,
    inputSchema: getCachedReviewInputSchema,
    inputJsonSchema: getCachedReviewInputJsonSchema,
    handler: (client, args) =>
      getCachedReview(client, args as GetCachedReviewArgs) as Promise<CallToolResult>,
  },
  {
    name: VALIDATE_REVIEW_NAME,
    description: VALIDATE_REVIEW_DESCRIPTION,
    inputSchema: validateReviewInputSchema,
    inputJsonSchema: validateReviewInputJsonSchema,
    handler: (client, args) =>
      validateReviewTool(client, args as ValidateReviewArgs, {
        token: process.env.GITEA_TOKEN,
        env: process.env,
      }) as Promise<CallToolResult>,
  },
  {
    name: PUBLISH_VALIDATED_REVIEW_NAME,
    description: PUBLISH_VALIDATED_REVIEW_DESCRIPTION,
    inputSchema: publishValidatedReviewInputSchema,
    inputJsonSchema: publishValidatedReviewInputJsonSchema,
    handler: (client, args) =>
      publishValidatedReview(client, args as PublishValidatedReviewArgs, {
        getToken: () => process.env.GITEA_TOKEN,
        env: process.env,
        sealBaseUrl: process.env.TECOLOTE_SEAL_BASE_URL,
        store: getPublicationStore(),
      }) as Promise<CallToolResult>,
  },
  {
    name: CREATE_PR_NAME,
    description: CREATE_PR_DESCRIPTION,
    inputSchema: createPrInputSchema,
    inputJsonSchema: createPrInputJsonSchema,
    handler: (client, args) => createPr(client, args as CreatePrArgs) as Promise<CallToolResult>,
  },
  {
    name: UPDATE_PR_NAME,
    description: UPDATE_PR_DESCRIPTION,
    inputSchema: updatePrInputSchema,
    inputJsonSchema: updatePrInputJsonSchema,
    handler: (client, args) => updatePr(client, args as UpdatePrArgs) as Promise<CallToolResult>,
  },
  {
    name: COMMENT_PR_NAME,
    description: COMMENT_PR_DESCRIPTION,
    inputSchema: commentPrInputSchema,
    inputJsonSchema: commentPrInputJsonSchema,
    handler: (client, args) => commentPr(client, args as CommentPrArgs) as Promise<CallToolResult>,
  },
  {
    name: INLINE_COMMENT_NAME,
    description: INLINE_COMMENT_DESCRIPTION,
    inputSchema: inlineCommentInputSchema,
    inputJsonSchema: inlineCommentInputJsonSchema,
    handler: (client, args) => inlineComment(client, args as InlineCommentArgs) as Promise<CallToolResult>,
  },
  {
    name: INLINE_SUGGESTION_NAME,
    description: INLINE_SUGGESTION_DESCRIPTION,
    inputSchema: inlineSuggestionInputSchema,
    inputJsonSchema: inlineSuggestionInputJsonSchema,
    handler: (client, args) => inlineSuggestion(client, args as InlineSuggestionArgs) as Promise<CallToolResult>,
  },
  {
    name: APPROVE_PR_NAME,
    description: APPROVE_PR_DESCRIPTION,
    inputSchema: approvePrInputSchema,
    inputJsonSchema: approvePrInputJsonSchema,
    handler: (client, args) => approvePr(client, args as ApprovePrArgs) as Promise<CallToolResult>,
  },
  {
    name: REJECT_PR_NAME,
    description: REJECT_PR_DESCRIPTION,
    inputSchema: rejectPrInputSchema,
    inputJsonSchema: rejectPrInputJsonSchema,
    handler: (client, args) => rejectPr(client, args as RejectPrArgs) as Promise<CallToolResult>,
  },
  {
    name: SUBMIT_REVIEW_NAME,
    description: SUBMIT_REVIEW_DESCRIPTION,
    inputSchema: submitReviewInputSchema,
    inputJsonSchema: submitReviewInputJsonSchema,
    handler: (client, args) => submitReview(client, args as SubmitReviewArgs) as Promise<CallToolResult>,
  },
  {
    name: RESOLVE_COMMENT_NAME,
    description: RESOLVE_COMMENT_DESCRIPTION,
    inputSchema: commentThreadSchema,
    inputJsonSchema: commentThreadInputJsonSchema,
    handler: (client, args) => resolveComment(client, args as CommentThreadArgs) as Promise<CallToolResult>,
  },
  {
    name: UNRESOLVE_COMMENT_NAME,
    description: UNRESOLVE_COMMENT_DESCRIPTION,
    inputSchema: commentThreadSchema,
    inputJsonSchema: commentThreadInputJsonSchema,
    handler: (client, args) => unresolveComment(client, args as CommentThreadArgs) as Promise<CallToolResult>,
  },
  {
    name: LIST_REVIEW_COMMENTS_NAME,
    description: LIST_REVIEW_COMMENTS_DESCRIPTION,
    inputSchema: listReviewCommentsInputSchema,
    inputJsonSchema: listReviewCommentsInputJsonSchema,
    handler: (client, args) => listReviewComments(client, args as ListReviewCommentsArgs) as Promise<CallToolResult>,
  },
  {
    name: REPLY_COMMENT_NAME,
    description: REPLY_COMMENT_DESCRIPTION,
    inputSchema: replyCommentInputSchema,
    inputJsonSchema: replyCommentInputJsonSchema,
    handler: (client, args) => replyComment(client, args as ReplyCommentArgs) as Promise<CallToolResult>,
  },
];

/**
 * Create the MCP server, validating required environment variables.
 * `toolDefinitions` defaults to the full registry; tests pass a custom list to
 * exercise the adapter (e.g. a handler that throws).
 */
export function createServer(toolDefinitions: readonly ToolDefinition[] = tools) {
  const baseUrl = process.env.GITEA_BASE_URL;
  const token = process.env.GITEA_TOKEN;

  if (!baseUrl) {
    throw new Error('Missing GITEA_BASE_URL environment variable');
  }
  if (!token) {
    throw new Error('Missing GITEA_TOKEN environment variable');
  }

  const client = new Client({ baseUrl, token });

  const server = new Server(
    { name: 'tecolote', version: PACKAGE_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: toolDefinitions.map(({ name, description, inputJsonSchema }) => ({
      name,
      description,
      inputSchema: inputJsonSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = toolDefinitions.find((t) => t.name === request.params.name);
    if (!tool) {
      return asToolError(new Error(`Tool not found: ${request.params.name}`)) as CallToolResult;
    }

    let parsedArgs: unknown;
    try {
      parsedArgs = tool.inputSchema.parse(request.params.arguments ?? {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return asToolError(new ValidationError(message)) as CallToolResult;
    }

    try {
      return await tool.handler(client, parsedArgs);
    } catch (error) {
      return asToolError(error) as CallToolResult;
    }
  });

  return { server, client };
}

/** Start the server on the stdio transport. */
export async function main() {
  const { server } = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Gitea MCP server running on stdio');
}

if (isMainModule(process.argv[1], import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

// Re-export helpers so tests and consumers can reuse them without another import
export { ok, asToolError };
