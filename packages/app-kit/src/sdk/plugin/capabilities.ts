import type { CapabilityModules } from '@atd/agent-contracts';
import type { Static, TSchema } from 'typebox';
import type { StreamHandle } from '../server/types.ts';

/*
 * Capability types for plugin code, derived from the service's capability registry
 * (`@atd/agent-contracts` `CAPABILITY_MODULES`), so a facade can never drift from what the broker
 * validates. Type-only: the plugin bundle pulls in no schema.
 */

type ModuleId = keyof CapabilityModules;
type ModuleOf<Id extends string> = Id extends `${infer M}.${string}` ? M & ModuleId : never;

/** Every capability op id (`ai.generate`, `agent.tasks.create`, `selection.read`, …). */
export type PluginOpId = {
  [M in ModuleId]: keyof CapabilityModules[M]['ops'] & string;
}[ModuleId];

/** Every capability event id a plugin can subscribe to. */
export type PluginEventId = {
  [M in ModuleId]: keyof CapabilityModules[M]['events'] & string;
}[ModuleId];

type OpDescriptor<Op extends PluginOpId> = CapabilityModules[ModuleOf<Op>]['ops'][Op &
  keyof CapabilityModules[ModuleOf<Op>]['ops']];
type EventDescriptor<E extends PluginEventId> = CapabilityModules[ModuleOf<E>]['events'][E &
  keyof CapabilityModules[ModuleOf<E>]['events']];

type SchemaOf<D, K extends string> = D extends { [P in K]: infer S extends TSchema }
  ? Static<S>
  : never;

/** What op `Op` takes, answers, and (for a streaming op) streams before its answer. */
export type PluginOpInput<Op extends PluginOpId> = SchemaOf<OpDescriptor<Op>, 'input'>;
export type PluginOpOutput<Op extends PluginOpId> = SchemaOf<OpDescriptor<Op>, 'output'>;
export type PluginOpChunk<Op extends PluginOpId> = SchemaOf<OpDescriptor<Op>, 'chunk'>;
/** What one delivery of event `E` carries. */
export type PluginEventData<E extends PluginEventId> = SchemaOf<EventDescriptor<E>, 'data'>;

/** An op that answers once. */
export type CallOp<Op extends PluginOpId> = (
  input: PluginOpInput<Op>,
) => Promise<PluginOpOutput<Op>>;
/** A streaming op: iterate the handle for chunks; `result` settles with the answer. */
export type StreamOp<Op extends PluginOpId> = (
  input: PluginOpInput<Op>,
) => StreamHandle<PluginOpChunk<Op>, PluginOpOutput<Op>>;

/**
 * The generic entry every typed facade wraps: any op by id, as the plugin's runtime. The service
 * checks the plugin's declared permissions and the user's consents on each call; a facade adds
 * types, never authority.
 */
export interface PluginCapabilities {
  call<Op extends PluginOpId>(op: Op, input: PluginOpInput<Op>): Promise<PluginOpOutput<Op>>;
  stream<Op extends PluginOpId>(
    op: Op,
    input: PluginOpInput<Op>,
  ): StreamHandle<PluginOpChunk<Op>, PluginOpOutput<Op>>;
  /** Iterate for deliveries; `cancel` (or leaving the loop) ends the subscription. */
  subscribe<E extends PluginEventId>(event: E): StreamHandle<PluginEventData<E>, null>;
}

/** The typed capability facades of `atd`, one per module a plugin may use. */
export interface PluginCapabilityFacades {
  readonly ai: { generate: CallOp<'ai.generate'>; stream: StreamOp<'ai.stream'> };
  readonly agent: {
    /** A background task run to its end, streaming its progress; the task names the plugin. */
    run: StreamOp<'agent.run'>;
    readonly tasks: {
      /** A task the user sees and continues in the panel; answers once its run is accepted. */
      create: CallOp<'agent.tasks.create'>;
      /** A follow-up run of a task this plugin created. */
      continue: CallOp<'agent.tasks.continue'>;
    };
  };
  readonly memory: {
    search: CallOp<'memory.search'>;
    read: CallOp<'memory.read'>;
    write: CallOp<'memory.write'>;
  };
  readonly mcp: { listTools: CallOp<'mcp.listTools'>; callTool: CallOp<'mcp.callTool'> };
  readonly web: { search: CallOp<'web.search'>; fetch: CallOp<'web.fetch'> };
  /** The only network a sandboxed runtime has (D15). */
  readonly net: { fetch: CallOp<'net.fetch'> };
  readonly notifications: { show: CallOp<'notifications.show'> };
  readonly status: { set: CallOp<'status.set'> };
  readonly resources: { read: CallOp<'resources.read'>; write: CallOp<'resources.write'> };
  /**
   * The user's files through the system's panels (not the plugin's own `storage.files`).
   * `files.import` is not offered to plugins until imports can land in their own resources.
   */
  readonly files: { pick: CallOp<'files.pick'>; save: CallOp<'files.save'> };
  readonly clipboard: { read: CallOp<'clipboard.read'>; write: CallOp<'clipboard.write'> };
  readonly selection: { read: CallOp<'selection.read'> };
  readonly links: { open: CallOp<'links.open'> };
}
