import {
  CompactTaskRequestSchema,
  CompactTaskResponseSchema,
  ContextBreakdownResponseSchema,
  DeleteTaskResponseSchema,
  ForkTaskRequestSchema,
  ForkTaskResponseSchema,
  parse,
  PatchTaskRequestSchema,
  PreviewTaskRequestSchema,
  PreviewTaskResponseSchema,
  ReplaceQueueRequestSchema,
  ReplaceQueueResponseSchema,
  TaskFoldersResponseSchema,
  TaskResponseSchema,
  TaskSearchQuerySchema,
  TaskSearchResponseSchema,
  type CompactTaskResponse,
  type ContextBreakdownResponse,
  type DeleteTaskResponse,
  type ForkTaskRequest,
  type ForkTaskResponse,
  type PatchTaskRequest,
  type PreviewTaskRequest,
  type PreviewTaskResponse,
  type ReplaceQueueResponse,
  type TaskFoldersResponse,
  type TaskResponse,
  type TaskSearchQuery,
  type TaskSearchResponse,
} from '@atd/agent-contracts';
import { dispositionName, manageRequest, toClientError } from './manage-request.js';
import { authHeaders, type AgentClientOptions } from './types.js';

/** Renames and/or retiers a task. */
export function patchTask(
  options: AgentClientOptions,
  taskId: string,
  body: PatchTaskRequest,
  fetchImpl?: typeof fetch,
): Promise<TaskResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}`,
    'PATCH',
    parse(PatchTaskRequestSchema, body),
    (json) => parse(TaskResponseSchema, json),
    fetchImpl,
  );
}

/** Deletes an idle task with its idempotency entries and orphaned requests. */
export function deleteTask(
  options: AgentClientOptions,
  taskId: string,
  fetchImpl?: typeof fetch,
): Promise<DeleteTaskResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}`,
    'DELETE',
    undefined,
    (json) => parse(DeleteTaskResponseSchema, json),
    fetchImpl,
  );
}

/** Replaces a task's pending follow-ups; steering is preserved. */
export function replaceQueue(
  options: AgentClientOptions,
  taskId: string,
  followUp: string[],
  fetchImpl?: typeof fetch,
): Promise<ReplaceQueueResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}/queue/replace`,
    'POST',
    parse(ReplaceQueueRequestSchema, { followUp }),
    (json) => parse(ReplaceQueueResponseSchema, json),
    fetchImpl,
  );
}

/** Compacts an idle task's context now, optionally focused by `instructions`. */
export function compactTask(
  options: AgentClientOptions,
  taskId: string,
  instructions?: string,
  fetchImpl?: typeof fetch,
): Promise<CompactTaskResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}/compact`,
    'POST',
    parse(CompactTaskRequestSchema, instructions === undefined ? {} : { instructions }),
    (json) => parse(CompactTaskResponseSchema, json),
    fetchImpl,
  );
}

/** A task's context usage split by category, computed from its live or stored session. */
export function taskContextBreakdown(
  options: AgentClientOptions,
  taskId: string,
  fetchImpl?: typeof fetch,
): Promise<ContextBreakdownResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}/context`,
    'GET',
    undefined,
    (json) => parse(ContextBreakdownResponseSchema, json),
    fetchImpl,
  );
}

/**
 * Tasks whose user or assistant messages hold every term of `query.query`, the most recently
 * updated first, each with the excerpt of its best-matching message.
 */
export function searchTasks(
  options: AgentClientOptions,
  query: TaskSearchQuery,
  fetchImpl?: typeof fetch,
): Promise<TaskSearchResponse> {
  const { query: text, limit, commands, captures, chrome } = parse(TaskSearchQuerySchema, query);
  const params = new URLSearchParams({ query: text });
  if (limit !== undefined) params.set('limit', String(limit));
  if (commands !== undefined) params.set('commands', commands);
  if (captures !== undefined) params.set('captures', captures);
  if (chrome !== undefined) params.set('chrome', chrome);
  return manageRequest(
    options,
    `/v1/tasks/search?${params.toString()}`,
    'GET',
    undefined,
    (json) => parse(TaskSearchResponseSchema, json),
    fetchImpl,
  );
}

/** Forks a task into a new one at the turn `body.entryId` starts; the source is unchanged. */
export function forkTask(
  options: AgentClientOptions,
  taskId: string,
  body: ForkTaskRequest,
  fetchImpl?: typeof fetch,
): Promise<ForkTaskResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}/fork`,
    'POST',
    parse(ForkTaskRequestSchema, body),
    (json) => parse(ForkTaskResponseSchema, json),
    fetchImpl,
  );
}

/** Read-only run preview: the snapshot a submit would freeze. */
export function previewTask(
  options: AgentClientOptions,
  body: PreviewTaskRequest,
  fetchImpl?: typeof fetch,
): Promise<PreviewTaskResponse> {
  return manageRequest(
    options,
    '/v1/tasks/preview',
    'POST',
    parse(PreviewTaskRequestSchema, body),
    (json) => parse(PreviewTaskResponseSchema, json),
    fetchImpl,
  );
}

/** Downloads raw resource bytes; headers carry the stored mime and name. */
export async function downloadResource(
  options: AgentClientOptions,
  resourceId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; mime: string; name: string }> {
  const response = await fetchImpl(
    `${options.baseUrl}/v1/resources/${encodeURIComponent(resourceId)}`,
    { method: 'GET', headers: authHeaders(options) },
  );
  if (!response.ok) {
    const json: unknown = await response.json().catch(() => null);
    throw toClientError(response.status, json);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    bytes,
    mime: response.headers.get('content-type') ?? 'application/octet-stream',
    name: dispositionName(response.headers.get('content-disposition')),
  };
}

/** The folders granted to a task, which its runs read without approval. */
export function taskFolders(
  options: AgentClientOptions,
  taskId: string,
  fetchImpl?: typeof fetch,
): Promise<TaskFoldersResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}/folders`,
    'GET',
    undefined,
    (json) => parse(TaskFoldersResponseSchema, json),
    fetchImpl,
  );
}

/** Revokes one folder grant for the task's later runs; answers the folders that remain. */
export function revokeTaskFolder(
  options: AgentClientOptions,
  taskId: string,
  folderId: string,
  fetchImpl?: typeof fetch,
): Promise<TaskFoldersResponse> {
  return manageRequest(
    options,
    `/v1/tasks/${encodeURIComponent(taskId)}/folders/${encodeURIComponent(folderId)}`,
    'DELETE',
    undefined,
    (json) => parse(TaskFoldersResponseSchema, json),
    fetchImpl,
  );
}
