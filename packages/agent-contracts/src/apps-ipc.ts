import { Type, type Static, type TSchema } from 'typebox';
import {
  AgentRunInputSchema,
  AiGenerateInputSchema,
  McpCallToolInputSchema,
  McpListToolsInputSchema,
  MemoryReadInputSchema,
  MemorySearchInputSchema,
  MemoryWriteInputSchema,
  WebFetchInputSchema,
  WebSearchInputSchema,
} from './app-capability-ops.js';
import { IpcIdSchema, type RuntimeCapReply } from './plugin-runtime.js';

/**
 * What app backends add to the runtime IPC (`plugin-runtime.ts`, which they speak like plugin
 * runtimes): the capability requests their own authorization serves until plan T7 moves apps
 * onto plugin consents (C9). The service builds an `AppCapRequest` from each `capCall` an app
 * backend sends, so the app broker receives one typed variant per operation; a `capCall` for any
 * other op is refused before it reaches the broker.
 */

const Message = <P extends Record<string, TSchema>>(properties: P) =>
  Type.Object(properties, { additionalProperties: false });

const capRequest = <C extends string, O extends string, I extends TSchema>(
  cap: C,
  op: O,
  input: I,
) =>
  Message({
    t: Type.Literal('cap'),
    id: IpcIdSchema,
    cap: Type.Literal(cap),
    op: Type.Literal(op),
    input,
  });

/**
 * An app backend's capability request, one variant per operation (`app-capability-ops.ts`): the
 * `capCall` of op `<cap>.<op>` split into its capability and operation. The service checks the
 * manifest and the app's grants (asking for consent first when the capability was never
 * answered), then answers with `capChunk`s for streaming operations and one `capResult`.
 */
export const AppCapRequestSchema = Type.Union([
  capRequest('ai', 'generate', AiGenerateInputSchema),
  capRequest('ai', 'stream', AiGenerateInputSchema),
  capRequest('agent', 'run', AgentRunInputSchema),
  capRequest('memory', 'search', MemorySearchInputSchema),
  capRequest('memory', 'read', MemoryReadInputSchema),
  capRequest('memory', 'write', MemoryWriteInputSchema),
  capRequest('mcp', 'listTools', McpListToolsInputSchema),
  capRequest('mcp', 'callTool', McpCallToolInputSchema),
  capRequest('web', 'search', WebSearchInputSchema),
  capRequest('web', 'fetch', WebFetchInputSchema),
]);
export type AppCapRequest = Static<typeof AppCapRequestSchema>;

/** The answers the app broker sends to one `AppCapRequest`: the runtime IPC's capability replies. */
export type AppParentMessage = RuntimeCapReply;
