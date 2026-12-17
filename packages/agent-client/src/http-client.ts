import { Type } from 'typebox';
import {
  CancelRunResponseSchema,
  ChildTranscriptResponseSchema,
  ConfirmReplyRequestSchema,
  ConfirmReplyResponseSchema,
  ErrorEnvelopeSchema,
  parse,
  QueueMessageRequestSchema,
  ResourceUploadResponseSchema,
  SnapshotResponseSchema,
  StatusResponseSchema,
  SubmitTaskRequestSchema,
  SubmitTaskResponseSchema,
  VoiceNavigationSchema,
  type VoiceNavigation,
  TaskResponseSchema,
  TaskSummaryResponseSchema,
  type CancelRunResponse,
  type ChildTranscriptResponse,
  type ConfirmReplyRequest,
  type ConfirmReplyResponse,
  type QueueMessageRequest,
  type ResourceUploadResponse,
  type SnapshotResponse,
  type StatusResponse,
  type SubmitTaskRequest,
  type SubmitTaskResponse,
  type TaskResponse,
  type TaskSummaryResponse,
} from '@atd/agent-contracts';
import { authHeaders, AgentClientError, type AgentClientOptions } from './types.js';

const CapabilityOkSchema = Type.Object({ ok: Type.Boolean() }, { additionalProperties: false });

/** Typed HTTP client for the agent service; fetch is injected for testing. */
export class AgentHttpClient {
  constructor(
    private readonly options: AgentClientOptions,
    // Browsers reject `fetch` called as a method of another object ("Illegal invocation").
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  status(): Promise<StatusResponse> {
    return this.request('/v1/status', 'GET', undefined, (json) =>
      parse(StatusResponseSchema, json),
    );
  }

  submit(body: SubmitTaskRequest): Promise<SubmitTaskResponse> {
    return this.request('/v1/tasks', 'POST', parse(SubmitTaskRequestSchema, body), (json) =>
      parse(SubmitTaskResponseSchema, json),
    );
  }

  task(taskId: string): Promise<TaskResponse> {
    return this.request(`/v1/tasks/${encodeURIComponent(taskId)}`, 'GET', undefined, (json) =>
      parse(TaskResponseSchema, json),
    );
  }

  snapshot(taskId: string): Promise<SnapshotResponse> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/snapshot`,
      'GET',
      undefined,
      (json) => parse(SnapshotResponseSchema, json),
    );
  }

  /** The task without its transcript; cheap, the service reads no session for it. */
  summary(taskId: string): Promise<TaskSummaryResponse> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/summary`,
      'GET',
      undefined,
      (json) => parse(TaskSummaryResponseSchema, json),
    );
  }

  /** One child session's transcript; `childKey` is `<toolCallId>:<seq>` from the subagent details. */
  childTranscript(taskId: string, childKey: string): Promise<ChildTranscriptResponse> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/children/${encodeURIComponent(childKey)}/transcript`,
      'GET',
      undefined,
      (json) => parse(ChildTranscriptResponseSchema, json),
    );
  }

  cancel(taskId: string, runId: string): Promise<CancelRunResponse> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(runId)}/cancel`,
      'POST',
      {},
      (json) => parse(CancelRunResponseSchema, json),
    );
  }

  voiceNavigation(taskId: string, runId: string, body: VoiceNavigation): Promise<{ ok: boolean }> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(runId)}/voice-navigation`,
      'POST',
      parse(VoiceNavigationSchema, body),
      (json) => parse(CapabilityOkSchema, json),
    );
  }

  /** Stops pending suggested next steps for this run; completed suggestions remain available. */
  cancelNextSteps(taskId: string, runId: string): Promise<{ ok: boolean }> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(runId)}/next-steps/cancel`,
      'POST',
      {},
      (json) => parse(CapabilityOkSchema, json),
    );
  }

  confirm(body: ConfirmReplyRequest): Promise<ConfirmReplyResponse> {
    return this.request('/v1/confirms', 'POST', parse(ConfirmReplyRequestSchema, body), (json) =>
      parse(ConfirmReplyResponseSchema, json),
    );
  }

  queue(taskId: string, body: QueueMessageRequest): Promise<{ ok: boolean }> {
    return this.request(
      `/v1/tasks/${encodeURIComponent(taskId)}/queue`,
      'POST',
      parse(QueueMessageRequestSchema, body),
      (json) => parse(CapabilityOkSchema, json),
    );
  }

  upload(name: string, mime: string, bytes: Uint8Array): Promise<ResourceUploadResponse> {
    return this.rawRequest<unknown>(
      `/v1/resources?name=${encodeURIComponent(name)}&mime=${encodeURIComponent(mime)}`,
      'POST',
      bytes,
      'application/octet-stream',
    ).then((json) => parse(ResourceUploadResponseSchema, json));
  }

  private async request<T>(
    path: string,
    method: string,
    body: unknown,
    decode: (json: unknown) => T,
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.options.baseUrl}${path}`, {
      method,
      headers: {
        ...authHeaders(this.options),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) throw toClientError(response.status, json);
    return decode(json);
  }

  private async rawRequest<T>(
    path: string,
    method: string,
    body: Uint8Array,
    contentType: string,
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.options.baseUrl}${path}`, {
      method,
      headers: { ...authHeaders(this.options), 'content-type': contentType },
      body: body as Uint8Array<ArrayBuffer>,
    });
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) throw toClientError(response.status, json);
    return json as T;
  }
}

function toClientError(status: number, json: unknown): AgentClientError {
  try {
    const envelope = parse(ErrorEnvelopeSchema, json);
    return new AgentClientError(envelope.error.code, status, envelope.error.message);
  } catch {
    return new AgentClientError('internal', status, `Request failed with status ${status}.`);
  }
}
