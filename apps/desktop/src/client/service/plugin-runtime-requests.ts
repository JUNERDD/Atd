import {
  getPluginRuntime,
  reinstallPluginDevelopment,
  runCommand,
  restartPluginRuntime,
  setPluginDevelopment,
  stopPluginRuntime,
  withdrawPluginTrust,
  type AgentClientOptions,
} from '@atd/agent-client';
import {
  Identifier,
  McpApprovalRequestResultSchema,
  OperationId,
  parse,
  PluginIdSchema,
  RuntimeIdSchema,
  SlotSubjectSchema,
  TaskInputSchema,
  type McpApprovalRequestResult,
  type SlotSubject,
  type TaskInput,
} from '@atd/agent-contracts';
import { Type, type Static } from 'typebox';

/**
 * Runtime and development actions of the service bridge (cross-contracts C22–C24, C27, C28), part
 * of `ServiceRequestSchema`. Runtime ids follow `RuntimeIdSchema`, the pattern the runtime routes'
 * plugins have and the shell's trust dialog accepts (the shell and the service check ids again);
 * development routes take any plugin id, and a plugin command run its command id.
 */
const runtimeAction = <A extends string>(action: A) =>
  Type.Object(
    { action: Type.Literal(action), id: RuntimeIdSchema },
    { additionalProperties: false },
  );

export const PluginRuntimeRequestSchema = Type.Union([
  runtimeAction('pluginRuntime'),
  runtimeAction('pluginRuntimeRestart'),
  runtimeAction('pluginRuntimeStop'),
  runtimeAction('pluginTrustRequest'),
  runtimeAction('pluginTrustWithdraw'),
  Type.Object(
    { action: Type.Literal('pluginDevelopmentFollow'), id: PluginIdSchema, follow: Type.Boolean() },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal('pluginDevelopmentReinstall'), id: PluginIdSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('pluginCommandRun'),
      commandId: Identifier,
      operationId: OperationId,
      input: TaskInputSchema,
      subject: Type.Optional(SlotSubjectSchema),
    },
    { additionalProperties: false },
  ),
]);
export type PluginRuntimeRequest = Static<typeof PluginRuntimeRequestSchema>;

/**
 * Asks the host to confirm trusting a plugin's runtime in a native dialog the page cannot forge;
 * the shell records the trust itself on Trust (C22). Same answer as an MCP launch approval.
 */
export type RequestPluginTrust = (pluginId: string) => Promise<McpApprovalRequestResult>;

/**
 * The runtime half of the service bridge. Service answers cross as plain data, so the renderer
 * validates each DTO against the contract schemas (`use-plugin-runtime.ts`).
 */
export interface ServicePluginRuntimeBridge {
  /** `PluginRuntimeStatus` of a plugin that declares a runtime. */
  pluginRuntime: (id: string) => Promise<unknown>;
  /** Restarts it and clears its failure circuit; answers the new `PluginRuntimeStatus`. */
  restartPluginRuntime: (id: string) => Promise<unknown>;
  /** Stops it until something next needs it; answers the new `PluginRuntimeStatus`. */
  stopPluginRuntime: (id: string) => Promise<unknown>;
  /** Shows the native trust dialog; answers whether the user trusted it, and why not. */
  requestPluginTrust: (id: string) => Promise<McpApprovalRequestResult>;
  /** Withdraws trust so it runs sandboxed; answers the new `PluginRuntimeStatus`. */
  withdrawPluginTrust: (id: string) => Promise<unknown>;
  /** Follows the source folder or stops following it; answers the plugin's `PluginDetail`. */
  setPluginDevelopment: (id: string, follow: boolean) => Promise<unknown>;
  /** Reinstalls from the source folder once it settled; answers the plugin's `PluginDetail`. */
  reinstallPluginDevelopment: (id: string) => Promise<unknown>;
  /**
   * Runs a plugin command whose function runs in its plugin's runtime (`dispatch: 'runtime'`);
   * settles once the function returned, and opens no task. Rejects with the service's reason
   * (the runtime is untrusted, blocked or failed) and when the command started a task instead.
   * `subject` is what an item menu entry was opened on (`itemMenu:session`), passed to the function.
   */
  runPluginCommand: (
    commandId: string,
    operationId: string,
    input: TaskInput,
    subject?: SlotSubject,
  ) => Promise<void>;
}

/** The runtime bridge methods over the service bridge's transport. */
export function pluginRuntimeBridge(
  invoke: (request: PluginRuntimeRequest) => Promise<unknown>,
): ServicePluginRuntimeBridge {
  return {
    pluginRuntime: (id) => invoke({ action: 'pluginRuntime', id }),
    restartPluginRuntime: (id) => invoke({ action: 'pluginRuntimeRestart', id }),
    stopPluginRuntime: (id) => invoke({ action: 'pluginRuntimeStop', id }),
    requestPluginTrust: (id) =>
      invoke({ action: 'pluginTrustRequest', id }).then((answer) =>
        parse(McpApprovalRequestResultSchema, answer),
      ),
    withdrawPluginTrust: (id) => invoke({ action: 'pluginTrustWithdraw', id }),
    setPluginDevelopment: (id, follow) => invoke({ action: 'pluginDevelopmentFollow', id, follow }),
    reinstallPluginDevelopment: (id) => invoke({ action: 'pluginDevelopmentReinstall', id }),
    runPluginCommand: async (commandId, operationId, input, subject) => {
      await invoke({
        action: 'pluginCommandRun',
        commandId,
        operationId,
        input,
        ...(subject === undefined ? {} : { subject }),
      });
    },
  };
}

/** Runs one validated runtime or development action against the service or the host. */
export function handlePluginRuntimeRequest(
  options: AgentClientOptions,
  request: PluginRuntimeRequest,
  requestTrust: RequestPluginTrust,
): Promise<unknown> {
  switch (request.action) {
    case 'pluginRuntime':
      return getPluginRuntime(options, request.id);
    case 'pluginRuntimeRestart':
      return restartPluginRuntime(options, request.id);
    case 'pluginRuntimeStop':
      return stopPluginRuntime(options, request.id);
    case 'pluginTrustRequest':
      return requestTrust(request.id);
    case 'pluginTrustWithdraw':
      return withdrawPluginTrust(options, request.id);
    case 'pluginDevelopmentFollow':
      return setPluginDevelopment(options, { id: request.id, follow: request.follow });
    case 'pluginDevelopmentReinstall':
      return reinstallPluginDevelopment(options, request.id);
    case 'pluginCommandRun':
      return runPluginCommand(options, request);
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported plugin runtime action: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

/** Runs a dispatch command through the command run route (C28), which answers `{dispatched}`. */
async function runPluginCommand(
  options: AgentClientOptions,
  request: Extract<PluginRuntimeRequest, { action: 'pluginCommandRun' }>,
): Promise<{ dispatched: true }> {
  const { commandId, operationId, input, subject } = request;
  const answer = await runCommand(options, commandId, {
    operationId,
    input,
    ...(subject === undefined ? {} : { subject }),
  });
  if (!('dispatched' in answer))
    throw new Error('This command started a task instead of running in its plugin.');
  return answer;
}
