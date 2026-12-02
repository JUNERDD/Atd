import { Type, type Static } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { errorMessage } from '@atd/agent-contracts';
import type { CapabilityBroker, TaskCaller } from './capabilities/index.js';
import type { Gate } from './harness/gate.js';
import { auditUnattended, UNATTENDED_DESKTOP } from './unattended.js';

/** What the desktop tool needs from the service tool host (tool-proxies.ts). */
export interface DesktopToolHost {
  taskId: string;
  runId: () => string;
  /** The capability broker every shell module call goes through. */
  broker: Pick<CapabilityBroker, 'invoke'>;
  /** Whether the current run is unattended (unattended.ts): nobody is at the desktop. */
  unattended: () => boolean;
  audit: (entry: Record<string, unknown>) => void;
}

/** The shell module ops a task reaches through the tool (`capabilities-shell-modules.ts`). */
const DesktopOpSchema = Type.Union([
  Type.Literal('files.import'),
  Type.Literal('files.save'),
  Type.Literal('selection.read'),
  Type.Literal('clipboard.read'),
  Type.Literal('clipboard.write'),
]);
type DesktopOp = Static<typeof DesktopOpSchema>;

const DESCRIPTION = [
  'Desktop abilities the Atd app serves while it runs; each asks or shows the user something.',
  '- files.import {types?: string[], multiple?: boolean}: the user picks files, stored as',
  '  attachments; answers their resource ids, names, sizes and types.',
  '- files.save {suggestedName: string, bytesBase64: string}: the user saves the bytes (8 MB at',
  '  most) where they choose; answers {saved}.',
  '- selection.read and clipboard.read {}: the selected or copied text, after the user approves,',
  '  only while the Atd panel is visible.',
  '- clipboard.write {text: string}: copies the text after the user approves.',
].join('\n');

/**
 * The shell modules for an agent task: each call goes through the capability broker as consumer
 * `task`, so it passes the run's gate (`grant` and `sensitive` ops ask; session grants, tiers and
 * unattended refusals apply), is audited, and ends when the tool call does. The service never
 * touches the file picker, selection or clipboard itself; the shell serves them on its own
 * connection (capabilities/shell-host.ts). An unattended run gets an error up front: nobody is at
 * the desktop to answer a panel, and a clipboard write would change the person's clipboard unseen.
 */
export function registerDesktopTool(pi: ExtensionAPI, host: DesktopToolHost, gate: Gate): void {
  pi.registerTool({
    name: 'desktop',
    label: 'Desktop abilities',
    description: DESCRIPTION,
    parameters: Type.Object(
      { capability: DesktopOpSchema, input: Type.Optional(Type.Unknown()) },
      { additionalProperties: false },
    ),
    executionMode: 'sequential',
    async execute(toolCallId, args, signal) {
      signal?.throwIfAborted();
      const params = args as { capability: DesktopOp; input?: unknown };
      const runId = host.runId();
      if (host.unattended()) {
        const tool = `desktop:${params.capability}`;
        auditUnattended(host.audit, {
          taskId: host.taskId,
          runId,
          tool,
          kind: 'desktop',
          title: tool,
        });
        return {
          content: [{ type: 'text', text: UNATTENDED_DESKTOP }],
          details: {},
          isError: true,
        };
      }
      const caller: TaskCaller = {
        kind: 'task',
        taskId: host.taskId,
        runId,
        toolCallId,
        gate,
        unattended: host.unattended,
        audit: host.audit,
      };
      try {
        const options = signal ? { signal } : {};
        const value = await host.broker.invoke(
          caller,
          params.capability,
          params.input ?? {},
          options,
        );
        return { content: [{ type: 'text', text: JSON.stringify(value) }], details: {} };
      } catch (error) {
        // A failed call is an error result, not a success the model reads as an answer.
        return {
          content: [{ type: 'text', text: `Desktop capability failed: ${errorMessage(error)}` }],
          details: {},
          isError: true,
        };
      }
    },
  });
}
