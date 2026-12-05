import type { CapabilityConsumer, CapabilityPluginConsumer } from '@atd/agent-contracts';
import type { Gate } from '../harness/gate.js';

/**
 * A call from an agent task, as the task's tool host builds it from the run binding. Its gate is
 * the run's `createGate` (harness/gate.ts), so a capability a task uses passes the same tier,
 * session grants, review, confirms and unattended rule as every other guarded tool.
 */
export interface TaskCaller {
  kind: 'task';
  taskId: string;
  runId: string;
  /** The tool call the capability serves; confirms and audit lines name it. */
  toolCallId: string;
  gate: Gate;
  /** Whether the run is unattended (unattended.ts): nobody is present to perform a gesture. */
  unattended: () => boolean;
  /** The run's audit (`AuditWriter.append`). */
  audit: (entry: Record<string, unknown>) => void;
}

/**
 * Who calls the broker. Each boundary constructs it from what it knows for certain, never from a
 * request body: the renderer's main frame, a task's run binding, a plugin runtime's spawn
 * closure, or a plugin surface's iframe element or shell window registration.
 */
export type CapabilityCaller = { kind: 'renderer' } | TaskCaller | CapabilityPluginConsumer;

/** The caller as audit lines record it; only identity fields are copied. */
export function consumerOf(caller: CapabilityCaller): CapabilityConsumer {
  if (caller.kind === 'renderer') return { kind: 'renderer' };
  if (caller.kind === 'task') return { kind: 'task', taskId: caller.taskId, runId: caller.runId };
  return pluginConsumerOf(caller);
}

/** A plugin caller as a pending request records it. */
export function pluginConsumerOf(caller: CapabilityPluginConsumer): CapabilityPluginConsumer {
  return caller.kind === 'plugin-runtime'
    ? { kind: 'plugin-runtime', pluginId: caller.pluginId }
    : { kind: 'plugin-surface', pluginId: caller.pluginId, surfaceId: caller.surfaceId };
}

/** The plugin a call comes from, if any. */
export function pluginOf(caller: CapabilityCaller): string | undefined {
  return caller.kind === 'plugin-runtime' || caller.kind === 'plugin-surface'
    ? caller.pluginId
    : undefined;
}
