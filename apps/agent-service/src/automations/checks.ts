import {
  findModelAlias,
  MAX_AUTOMATIONS,
  type Automation,
  type AutomationAction,
  type AutomationDraft,
  type AutomationStatus,
  type AutomationTrigger,
  type AutomationTriggerProblem,
  type ComputerHold,
  type ModelAlias,
  type ModelSelection,
  type ServiceCommandFull,
} from '@atd/agent-contracts';
import { CommandStore } from '../commands/store.js';
import { commandFingerprint } from '../commands/fingerprint.js';
import { defaultArguments, parameterError, templateReferences } from '../commands/templates.js';
import { readTempCredentials } from '../credentials.js';
import { ConnectionStore } from '../credentials/connections.js';
import type { FolderStore } from '../folders/store.js';
import { findPluginCommand } from '../plugins/commands.js';
import { TEMP_CONNECTION_ID } from '../tasks/run-selection.js';
import { checkComputerDraft } from './computer-checks.js';
import type { AutomationComputer } from './computer-deps.js';
import { grantProblem } from './computer-grant.js';
import { policyModelAvailable } from './model-policy.js';
import { scheduleProblem, validTimeZone } from './schedule.js';

/**
 * What must hold for an automation to be saved and to fire: its trigger resolves, its folders are
 * registered, its model's connection exists, and a command action names an enabled command that
 * can run with nobody present. Saves refuse with a 400 whose message names the problem code;
 * the list reports the same checks as `AutomationStatus.problem` once something changed later.
 */

export interface CheckContext {
  folders: Pick<FolderStore, 'resolve'>;
  /** The saved automations, for chain targets and loops. */
  automations: readonly Automation[];
  lookups: Lookups;
  now: number;
  /** Computer use; absent when the service runs without it. */
  computer?: AutomationComputer;
  /** The automation's standing computer hold (`AutomationState.computerHold`). */
  hold: (automationId: string) => ComputerHold | undefined;
  /** Whether it is a plugin automation nobody has set up yet (`AutomationStore.unconfigured`). */
  unconfigured: (automationId: string) => boolean;
}

/** The saved commands and provider connections, read once per check. */
export interface Lookups {
  command(id: string): Promise<ServiceCommandFull | null>;
  /** Whether a run could get a model: the chosen connection, else a default one or env credentials. */
  modelAvailable(model: ModelSelection | undefined): Promise<boolean>;
  /** Whether a saved model alias exists and its connection is connected or temporary. */
  aliasAvailable(aliasId: string): Promise<boolean>;
  /** Saved display name of a model alias, or null when missing. */
  aliasName?(aliasId: string): Promise<string | null>;
}

export function lookups(dataDir: string): Lookups {
  let connections: Promise<ConnectionStore | null> | undefined;
  const commands = new Map<string, Promise<ServiceCommandFull | null>>();
  const loadConnections = () => {
    connections ??= ConnectionStore.load(dataDir).catch(() => null);
    return connections;
  };
  const connectionAvailable = (
    store: ConnectionStore | null,
    connectionId: string | null | undefined,
  ): boolean => {
    const temp = readTempCredentials() !== null;
    if (connectionId === TEMP_CONNECTION_ID) return temp;
    // A disconnected connection would only fail the run at its start.
    return (
      store?.data.connections.some(
        (item) => item.connectionId === connectionId && item.connected,
      ) ?? false
    );
  };
  return {
    command(id) {
      let found = commands.get(id);
      if (!found) {
        found = findCommand(dataDir, id);
        commands.set(id, found);
      }
      return found;
    },
    async modelAvailable(model) {
      const store = await loadConnections();
      const temp = readTempCredentials() !== null;
      if (model) return connectionAvailable(store, model.connectionId);
      const defaultAlias = findModelAlias(
        store?.data.aliases,
        store?.data.defaultAliasId ?? undefined,
      );
      if (defaultAlias && connectionAvailable(store, defaultAlias.connectionId)) return true;
      return connectionAvailable(store, store?.data.defaultConnectionId) || temp;
    },
    async aliasAvailable(aliasId) {
      const store = await loadConnections();
      const alias = findModelAlias(store?.data.aliases, aliasId);
      return alias !== undefined && connectionAvailable(store, alias.connectionId);
    },
    async aliasName(aliasId) {
      const store = await loadConnections();
      return findModelAlias(store?.data.aliases, aliasId)?.name ?? null;
    },
  };
}

type Problem = NonNullable<AutomationStatus['problem']>;

const PROBLEM_TEXT: Record<Exclude<Problem, 'commandUnavailable'>, string> = {
  invalidExpression:
    'The schedule cannot be read: use a five-field cron expression without "?", or a one-time date and time with an offset.',
  tooFrequent: 'The schedule would run more often than every 15 minutes.',
  invalidTimeZone: 'The time zone is not a known IANA time zone.',
  inPast: 'The one-time run lies in the past.',
  unknownFolder: 'A folder is not registered; choose it again.',
  unknownAutomation: 'The automation it follows does not exist.',
  chainLoop: 'Following that automation would make a chain lead back to this one.',
  folderUnavailable: 'The watched folder cannot be read.',
  modelUnavailable: "The chosen model's provider connection no longer exists.",
  computerNeedsAuthorization:
    'Its computer actions are not authorized for this version; run a trial and authorize it again.',
  computerHold: 'An earlier run left computer actions unresolved; review that run first.',
  needsConfiguration:
    'It comes from a plugin and is not set up yet: review and save its settings first.',
};

/** The 400 a save answers: the code in parentheses, then a sentence. */
export function problemError(problem: Problem, detail?: string): TypeError {
  const text =
    problem === 'commandUnavailable'
      ? (detail ?? 'The command cannot run.')
      : PROBLEM_TEXT[problem];
  // The client reads the code in parentheses to word the problem itself; keep this format.
  return new TypeError(`Invalid automation (${problem}): ${text}`);
}

export function folderRegistered(folders: Pick<FolderStore, 'resolve'>, id: string): boolean {
  try {
    folders.resolve([id]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Why `trigger` cannot fire, for the automation `automationId` (absent for a new one). `forSave`
 * adds the checks only a save or preview makes (a one-time run in the past, cron spacing).
 */
export function triggerProblem(
  trigger: AutomationTrigger,
  ctx: CheckContext,
  automationId: string | undefined,
  forSave: boolean,
): AutomationTriggerProblem | undefined {
  switch (trigger.kind) {
    case 'schedule':
      return scheduleProblem(trigger, ctx.now, forSave);
    case 'folder':
      return folderRegistered(ctx.folders, trigger.folderId) ? undefined : 'unknownFolder';
    case 'idle':
      return validTimeZone(trigger.timezone) ? undefined : 'invalidTimeZone';
    case 'automation': {
      if (trigger.automationId === automationId) return 'chainLoop';
      if (!ctx.automations.some((item) => item.id === trigger.automationId))
        return 'unknownAutomation';
      return automationId !== undefined &&
        chainReaches(trigger.automationId, automationId, ctx.automations)
        ? 'chainLoop'
        : undefined;
    }
  }
}

/** Whether following the chain upstream from `start` reaches `target`. */
function chainReaches(start: string, target: string, automations: readonly Automation[]): boolean {
  let current: string | undefined = start;
  for (let step = 0; current !== undefined && step <= MAX_AUTOMATIONS; step += 1) {
    if (current === target) return true;
    const trigger: AutomationTrigger | undefined = automations.find(
      (item) => item.id === current,
    )?.trigger;
    current = trigger?.kind === 'automation' ? trigger.automationId : undefined;
  }
  return false;
}

/** The saved command an action names: the user's own first, then an installed plugin's. */
export async function findCommand(dataDir: string, id: string): Promise<ServiceCommandFull | null> {
  const own = await CommandStore.load(dataDir)
    .then((store) => store.list().find((command) => command.id === id))
    .catch(() => undefined);
  if (own) return own;
  return (await findPluginCommand(dataDir, id).catch(() => null))?.value ?? null;
}

/**
 * Why the command cannot run unattended with the action's values, or undefined. Selection,
 * clipboard and screenshot input need a person at the Mac, `{{files}}` needs a folder trigger,
 * and a plugin command that runs in its plugin (`dispatch`) starts no task to run.
 */
export function commandRefusal(
  command: ServiceCommandFull | null,
  action: Extract<AutomationAction, { kind: 'command' }>,
  trigger: AutomationTrigger,
): string | undefined {
  if (!command) return 'The command no longer exists.';
  if (!command.enabled) return 'The command is turned off.';
  if (command.dispatch === 'runtime') return 'The command runs in its plugin and starts no task.';
  const { input } = command;
  if (input.source === 'selection' || input.selection)
    return 'The command reads selected text, which nobody selects while an automation runs.';
  if (input.source === 'clipboard' || input.clipboard)
    return 'The command reads the clipboard, which an automation cannot capture.';
  if (input.source === 'screenshot')
    return 'The command takes a screenshot, which an automation cannot capture.';
  if (input.required && !action.input.trim()) return 'The command needs input text.';
  const references = templateReferences(command.instructions).map((reference) => reference.name);
  if (references.includes('files') && trigger.kind !== 'folder')
    return 'The command needs files, which only a folder trigger hands it.';
  const values = { ...defaultArguments(command), ...action.arguments };
  for (const key of Object.keys(values))
    if (!command.parameters.some((parameter) => parameter.key === key))
      return `The command has no parameter "${key}".`;
  for (const parameter of command.parameters) {
    const error = parameterError(parameter, values[parameter.key]);
    if (error) return error;
  }
  return undefined;
}

/**
 * The model a run really uses: the automation's own pick, else a command's fixed model, else
 * none, which means the default connection's default model at fire time.
 */
export function runModel(
  automation: AutomationDraft,
  command: ServiceCommandFull | null,
  aliases?: readonly ModelAlias[],
): ModelSelection | undefined {
  if (automation.policy.model) return automation.policy.model;
  if (automation.policy.aliasId) {
    const alias = findModelAlias(aliases, automation.policy.aliasId);
    return alias ? { connectionId: alias.connectionId, modelId: alias.modelId } : undefined;
  }
  if (automation.action.kind !== 'command' || !command) return undefined;
  if (command.model.mode === 'fixed') {
    return { connectionId: command.model.connectionId, modelId: command.model.modelId };
  }
  if (command.model.mode === 'alias') {
    const alias = findModelAlias(aliases, command.model.aliasId);
    return alias ? { connectionId: alias.connectionId, modelId: alias.modelId } : undefined;
  }
  return undefined;
}

/**
 * Whether the policy's readable folders are registered. A memory consolidation reads no folder,
 * so the folders it carries are ignored, as its tier, tools and memory switch are.
 */
function policyFoldersRegistered(
  draft: AutomationDraft,
  folders: Pick<FolderStore, 'resolve'>,
): boolean {
  if (draft.action.kind === 'consolidateMemory') return true;
  return draft.policy.folderIds.every((id) => folderRegistered(folders, id));
}

/** Refuses a draft that cannot be saved; `automationId` names the automation an update edits. */
export async function checkDraft(
  draft: AutomationDraft,
  ctx: CheckContext,
  automationId: string | undefined,
): Promise<void> {
  if (draft.policy.model && draft.policy.aliasId) {
    throw new TypeError('An automation policy cannot set both a model and a model alias.');
  }
  const trigger = triggerProblem(draft.trigger, ctx, automationId, true);
  if (trigger) throw problemError(trigger);
  if (!policyFoldersRegistered(draft, ctx.folders)) throw problemError('unknownFolder');
  if (draft.policy.aliasId && !(await ctx.lookups.aliasAvailable(draft.policy.aliasId)))
    throw problemError('modelUnavailable');
  if (draft.policy.model && !(await ctx.lookups.modelAvailable(draft.policy.model)))
    throw problemError('modelUnavailable');
  if (draft.action.kind === 'command') {
    const command = await ctx.lookups.command(draft.action.commandId);
    const refusal = commandRefusal(command, draft.action, draft.trigger);
    if (refusal) throw problemError('commandUnavailable', refusal);
    if (
      !draft.policy.model &&
      !draft.policy.aliasId &&
      command?.model.mode === 'alias' &&
      !(await ctx.lookups.aliasAvailable(command.model.aliasId))
    ) {
      throw problemError('modelUnavailable');
    }
  }
  checkComputerDraft(draft, ctx.computer?.bindings);
}

/**
 * Whether the automation's computer scope is authorized as it is now: its grant matches the live
 * definition, recipe and bindings, is not revoked, and a command action's command still has the
 * fingerprint the grant approved. An automation without a computer scope needs no grant.
 */
export function computerAuthorized(
  automation: Automation,
  ctx: CheckContext,
  command: ServiceCommandFull | null,
): boolean {
  if (!automation.policy.computer) return true;
  if (!ctx.computer || grantProblem(automation, ctx.computer.bindings)) return false;
  if (automation.action.kind !== 'command') return true;
  return (
    command !== null && automation.computerGrant?.commandFingerprint === commandFingerprint(command)
  );
}

/**
 * Why a saved automation cannot fire as it is now (`AutomationStatus.problem`): it is a plugin
 * automation not set up yet, its trigger, a folder, its command or its model no longer resolves,
 * a computer hold stands, or its computer scope is not authorized as it is now. `folderTrouble`
 * is what the last scan of its watched folder found.
 */
export async function firingProblem(
  automation: Automation,
  ctx: CheckContext,
  folderTrouble: boolean,
): Promise<Problem | undefined> {
  if (ctx.unconfigured(automation.id)) return 'needsConfiguration';
  const trigger = triggerProblem(automation.trigger, ctx, automation.id, false);
  if (trigger) return trigger;
  if (folderTrouble || !policyFoldersRegistered(automation, ctx.folders))
    return 'folderUnavailable';
  const { action } = automation;
  const command = action.kind === 'command' ? await ctx.lookups.command(action.commandId) : null;
  if (action.kind === 'command' && commandRefusal(command, action, automation.trigger))
    return 'commandUnavailable';
  if (!(await policyModelAvailable(automation, command, ctx.lookups))) return 'modelUnavailable';
  if (automation.policy.computer && ctx.hold(automation.id)) return 'computerHold';
  if (!computerAuthorized(automation, ctx, command)) return 'computerNeedsAuthorization';
  return undefined;
}
