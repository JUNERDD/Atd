import { Type } from 'typebox';
import { Compile } from 'typebox/compile';
import { Identifier, type ServiceBlock } from '@atd/agent-contracts';
import type { ServiceBranchItem } from '../transcript-branch.js';

/** These are host entries, with no fabricated model messages, usage, or editable user prompts. */
export const PLUGIN_STEP = 'app-spoken-plugin-step';
export const PLUGIN_RESULT = 'app-spoken-plugin-result';
const invocation = Compile(
  Type.Object(
    {
      runId: Identifier,
      name: Type.String({ minLength: 1, maxLength: 120 }),
      text: Type.String({ maxLength: 100000 }),
      at: Type.Number(),
    },
    { additionalProperties: false },
  ),
);
const result = Compile(
  Type.Object(
    {
      runId: Identifier,
      text: Type.String({ minLength: 1, maxLength: 100000 }),
      at: Type.Number(),
    },
    { additionalProperties: false },
  ),
);

export function invocationBlock(
  item: Extract<ServiceBranchItem, { type: 'custom' }>,
  runId: string,
): ServiceBlock | undefined {
  const { data } = item;
  if (item.customType !== PLUGIN_STEP || !invocation.Check(data) || data.runId !== runId) return;
  return {
    kind: 'user',
    id: `plugin-command:${runId}`,
    runId,
    timestamp: data.at,
    endedAt: data.at,
    text: [data.name, data.text].filter(Boolean).join('\n\n'),
  };
}

/** Pi's custom messages are user messages on its next prompt. Keep this local artifact
 * in a host entry so a later model only sees it if selected explicitly as command input. */
export function pluginResultBlock(
  item: Extract<ServiceBranchItem, { type: 'custom' }>,
  runId: string,
): ServiceBlock | undefined {
  const { data } = item;
  if (item.customType !== PLUGIN_RESULT || !result.Check(data) || data.runId !== runId) return;
  return {
    kind: 'assistant',
    id: `plugin-text:${runId}`,
    runId,
    timestamp: data.at,
    endedAt: data.at,
    text: data.text,
    streaming: false,
    stopReason: 'stop',
    error: '',
  };
}
