import {
  canonicalJson,
  type RunReference,
  type ServiceCommandFull,
  type TaskRun,
} from '@atd/agent-contracts';
import type { Ledger } from '../ledger.js';
import { commandFingerprint } from './fingerprint.js';
import { withLastArgumentsOf } from './last-arguments.js';
import { spokenCatalog } from './spoken-catalog.js';

export interface TurnContext {
  dataDir: string;
  agentDir: string;
  ledger: Ledger;
  current: () => string;
  root: TaskRun;
  rootReferences: () => readonly RunReference[];
  inspected: Map<string, string>;
  answer: (runId: string) => string;
  results: () => string[];
  sources: () => { runId: string; name: string; sourceRunId: string }[];
  utterances: () => Map<string, string>;
  outputs: () => { callId: string; name: string; output: string }[];
}

export interface SpokenSourceStep {
  source: 'utterance' | 'previous' | 'result' | 'excerpt' | 'none';
  runId?: string;
  callId?: string;
  excerpt?: string;
}

/** Editing an alias or remembered arguments need not change the saved command revision. */
export function inspectedDefinition(
  { plugin, scope, model }: Awaited<ReturnType<typeof spokenCatalog>>[number],
  command: ServiceCommandFull,
) {
  return canonicalJson({
    plugin,
    scope,
    model,
    revision: command.revision,
    fingerprint: commandFingerprint(command),
    lastArguments: command.lastArguments,
  });
}

export async function discoverSpokenCommands(ctx: TurnContext, id?: string) {
  const { inspected } = ctx;
  const catalog = await spokenCatalog(ctx);
  if (id) {
    const entry = catalog.find((c) => c.command.id === id);
    if (!entry) throw new Error('Command unavailable. Ask the user how to proceed.');
    const command = await withLastArgumentsOf(ctx.dataDir, entry.command);
    inspected.set(id, inspectedDefinition(entry, command));
    const {
      name,
      description,
      revision,
      pluginId,
      parameters,
      input,
      output,
      tools,
      memory,
      model,
      dispatch,
      lastArguments,
    } = command;
    return {
      id,
      acceptsText: !entry.noText,
      ...(entry.plugin
        ? {
            pluginRevision: entry.plugin.revision,
            destination: entry.plugin.destination,
            result:
              dispatch === 'view' || dispatch === 'surface'
                ? 'displayOnly'
                : dispatch === 'runtime'
                  ? 'optionalText'
                  : 'answer',
          }
        : {}),
      name,
      description,
      revision,
      pluginId,
      parameters,
      input,
      output,
      tools,
      memory,
      model,
      dispatch,
      lastArguments,
    };
  }
  return {
    results: ctx.results(),
    sources: ctx.sources(),
    utterances: [...ctx.utterances().keys()],
    outputs: ctx.outputs().map(({ callId, name }) => ({ callId, name })),
    commands: catalog.map(
      ({ command: { id, name, revision, pluginId, description, input, dispatch } }) => ({
        id,
        name,
        revision,
        pluginId,
        description,
        input,
        dispatch,
      }),
    ),
  };
}

export function resolveSpokenSource(ctx: TurnContext, step: SpokenSourceStep): string {
  const { source, runId, excerpt } = step;
  if (step.callId) {
    const record = ctx.outputs().find((t) => t.callId === step.callId);
    if (source !== 'excerpt' || runId || !excerpt?.trim() || !record?.output.includes(excerpt))
      throw new Error('Quote the authorized tool result exactly.');
    return excerpt;
  }
  if (
    (source !== 'excerpt' && excerpt) ||
    (runId && source !== 'excerpt' && source !== 'result' && source !== 'utterance')
  )
    throw new Error('Specify a single input source.');
  if (source === 'previous' || source === 'none') return '';
  if (source === 'utterance') {
    const words = runId ? ctx.utterances().get(runId) : ctx.current();
    if (!words?.trim()) throw new Error('Choose a request on the active branch.');
    return words;
  }
  const text = runId && ctx.results().includes(runId) ? ctx.answer(runId) : ctx.current();
  if (
    runId &&
    source === 'excerpt' &&
    excerpt?.trim() &&
    ctx.utterances().get(runId)?.includes(excerpt)
  )
    return excerpt;
  if (runId && !ctx.results().includes(runId))
    throw new Error('This answer is no longer on the active branch.');
  if (source === 'result' && runId && text.trim()) return text;
  if (source === 'excerpt' && excerpt?.trim() && text.includes(excerpt)) return excerpt;
  throw new Error('Choose an exact passage from the request or a result in this conversation.');
}
