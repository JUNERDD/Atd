import { randomUUID } from 'node:crypto';
import { Type, type Static } from 'typebox';
import {
  canonicalJson,
  CommandArgumentValuesSchema,
  SpokenDeliverySchema,
  SPOKEN_AGENT_NAME,
  Identifier,
  parse,
  readsSelection,
  type SpokenPlugin,
  type SpokenCommandStep,
  type ServiceModel,
  type ServiceCommandFull,
  type TaskInput,
} from '@atd/agent-contracts';
import { heldMessageInput } from '../tasks/held-queue.js';
import { commandFingerprint } from './fingerprint.js';
import { withLastArgumentsOf } from './last-arguments.js';
import { spokenCatalog } from './spoken-catalog.js';
import { inspectedDefinition, resolveSpokenSource, type TurnContext } from './spoken-discover.js';
import { checkSpokenPreview } from './spoken-scope.js';
import { defaultArguments, parameterError } from './templates.js';

export type { TurnContext } from './spoken-discover.js';

const strict = { additionalProperties: false };
export const SpokenStepSchema = Type.Object(
  {
    commandId: Identifier,
    expectedRevision: Type.Integer({ minimum: 1 }),
    source: Type.Enum(['utterance', 'previous', 'result', 'excerpt', 'none'], {
      description:
        'utterance uses the current request or a prior request by runId from utterances; previous uses the preceding command’s returned text only (never view/surface); result uses a named earlier answer; excerpt quotes part of these sources verbatim; none only for no-input commands.',
    }),
    runId: Type.Optional(Identifier),
    callId: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 256,
        description:
          'For excerpt only. A completed tool output from this turn listed by discover. Supply the exact excerpt and omit runId.',
      }),
    ),
    excerpt: Type.Optional(Type.String({ minLength: 1, maxLength: 100000 })),
    arguments: CommandArgumentValuesSchema,
    attachFiles: Type.Optional(Type.Boolean()),
    delivery: Type.Optional(SpokenDeliverySchema),
    continueWithAgent: Type.Optional(
      Type.Boolean({
        description:
          'Only on the last text step. Return its result to the original agent for further work requested in this turn, such as checking a calendar. No more commands.',
      }),
    ),
  },
  strict,
);
export const SpokenPlanSchema = Type.Array(SpokenStepSchema, { minItems: 1, maxItems: 8 });
type Step = Static<typeof SpokenStepSchema>;

export interface PlannedCommand {
  operationId: string;
  scope: SpokenCommandStep['scope'];
  model: ServiceModel;
  command: ServiceCommandFull;
  step: Step;
  plugin?: SpokenPlugin;
  input: TaskInput;
}

interface MissingFields {
  index: number;
  commandId: string;
  revision: number;
  known: TaskInput['arguments'];
  missing: string[];
}

export interface PendingFields {
  fields: MissingFields[];
  plans: PlannedCommand[];
}

/** A question's reply can fill its holes. Changing a destination, source or a known value
 * needs a new user request, not the previous question's approval. */
function checkResume(pending: PendingFields, current: PlannedCommand[]) {
  function locked(plan: PlannedCommand, index: number) {
    const missing = pending.fields.find((f) => f.index === index)?.missing ?? [];
    const { arguments: _args, ...source } = plan.step;
    // A translation can name its language for the first time after the user answered.
    // This hint only selects local copy. All previously supplied arguments stay fixed.
    const before = pending.plans[index]?.step.delivery;
    if (
      missing.length &&
      before?.kind === 'translation' &&
      !before.language &&
      source.delivery?.kind === 'translation'
    )
      source.delivery = before;
    return {
      source,
      plugin: plan.plugin,
      scope: plan.scope,
      model: plan.model,
      fingerprint: commandFingerprint(plan.command),
      text: plan.input.text,
      known: Object.fromEntries(
        Object.entries(plan.input.arguments).filter(([key]) => !missing.includes(key)),
      ),
    };
  }
  if (canonicalJson(current.map(locked)) !== canonicalJson(pending.plans.map(locked)))
    throw new Error('The plan changed. Only fill the requested fields or ask for a new request.');
}

export async function planSpokenCommands(
  ctx: TurnContext,
  raw: unknown,
  pending?: PendingFields,
): Promise<PlannedCommand[] | PendingFields> {
  const steps = parse(SpokenPlanSchema, raw);
  const catalog = await spokenCatalog(ctx);
  const plans: PlannedCommand[] = [];
  const fields: MissingFields[] = [];
  for (const step of steps) {
    const entry = catalog.find((candidate) => candidate.command.id === step.commandId);
    const current = entry?.command;
    if (!current || current.revision !== step.expectedRevision)
      throw new Error('Command unavailable or changed. Inspect the current definition.');
    if (step.source === 'previous' && !plans.length)
      throw new Error('The first command needs an explicit source.');
    if (
      step.continueWithAgent &&
      (step !== steps.at(-1) || current.dispatch === 'view' || current.dispatch === 'surface')
    )
      throw new Error('Only the final text result can return to the task agent.');
    const { plugin, noText, model, scope } = entry;
    const command = await withLastArgumentsOf(ctx.dataDir, current);
    if (ctx.inspected.get(current.id) !== inspectedDefinition(entry, command))
      throw new Error('Describe the current command before planning it.');
    if (noText && step.source !== 'none')
      throw new Error('This action takes no text. Use source none or choose a different command.');
    const prior = plans.at(-1);
    if (step.source === 'previous' && prior) {
      if (prior.command.dispatch === 'view' || prior.command.dispatch === 'surface')
        throw new Error('A plugin window has no text result. Choose an independent source.');
      if (prior.plugin) prior.plugin.forwardsTo = current.name;
    }
    if (step.attachFiles && (!ctx.root.snapshot.input.files.length || current.dispatch))
      throw new Error('This action cannot receive the requested files.');
    const text = resolveSpokenSource(ctx, step);
    if (text.length > 100000) throw new Error('Choose a shorter source passage.');
    if (Object.keys(step.arguments).some((key) => !command.parameters.some((p) => p.key === key)))
      throw new Error('This command does not accept those arguments. Describe it again.');
    const input = {
      ...heldMessageInput(text),
      selection: readsSelection(command.input) ? text : '',
      files: step.attachFiles ? ctx.root.snapshot.input.files : [],
      arguments: { ...defaultArguments(command), ...command.lastArguments, ...step.arguments },
    };
    const missing: string[] = [];
    for (const parameter of command.parameters) {
      const value = input.arguments[parameter.key];
      const error = parameterError(parameter, value);
      if (!error) continue;
      if (value !== undefined && !(typeof value === 'string' && !value.trim()))
        throw new TypeError(error);
      missing.push(parameter.key);
    }
    if (missing.length) {
      fields.push({
        index: plans.length,
        commandId: command.id,
        revision: command.revision,
        known: input.arguments,
        missing,
      });
    } else if (current.dispatch) {
      // A function or window description is plugin data, never a prompt template.
      if (current.input.required && !text.trim() && step.source !== 'previous')
        throw new Error('Choose an input source for this plugin.');
    } else if (step.source === 'previous') {
      // Check the known parameters before any step starts. Resolve the real input again at launch.
      await checkSpokenPreview(
        ctx,
        command,
        {
          ...input,
          text: 'previous result',
          selection: readsSelection(command.input) ? 'previous result' : '',
        },
        model,
      );
    } else await checkSpokenPreview(ctx, command, input, model);
    plans.push({
      command,
      model,
      scope,
      input,
      step,
      operationId: randomUUID(),
      ...(plugin
        ? {
            plugin: {
              ...plugin,
              ...(step.continueWithAgent ? { forwardsTo: SPOKEN_AGENT_NAME } : {}),
            },
          }
        : {}),
    });
  }
  if (pending) checkResume(pending, plans);
  return fields.length ? { fields, plans } : plans;
}
