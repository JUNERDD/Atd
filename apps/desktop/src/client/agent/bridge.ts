import type { RunPolicy } from './run-policy';
import type { Static } from 'typebox';
import type {
  CommandOutput,
  CompactRefusal,
  ContextBreakdown,
  MemoryCreateRequest,
  MemoryProblem,
  MemoryProposal,
  MemorySaveRequest,
  MemorySettingsRequest,
  MemoryUnit,
  TaskContextState,
  TaskSearchQuery,
  TaskSearchResponse,
} from '@atd/agent-contracts';
import type { ArgumentValues, CommandDefinition } from './command-schema';
import type { AgentTask, Artifact, FileRef, RunSnapshot, TaskInput } from './task-schema';
import type { PermissionAnswer, PermissionRequest, PermissionTier } from './permission-schema';
import type { AgentRequestSchema } from './request-schema';
import type { AutomationSessionTarget, CommandSession, ExtensionSession } from './session-handoff';
import type { Block, ChildTranscriptPatch, QueueState, TranscriptPatch } from './transcript-schema';
import type { TaskActivity } from './task-activity';
import type { SaveContent } from '../../native-bridge/calls';
import type { CallParams, CallResult, EventPayload } from '../../native-bridge/client';

/**
 * Memory as Settings, Personal's Memory tab and the `@` panel show it: every unit in Settings order
 * (a turned-off one stays listed, editable and deletable, but runs cannot read, search, learn from
 * or reference it), the learner's pending proposals, unit files the service could not read, and
 * the learning settings. `error` says why the last read failed, or that the service is not
 * connected; it is empty after a read that answered.
 */
export interface MemorySnapshot {
  units: MemoryUnit[];
  proposals: MemoryProposal[];
  problems: MemoryProblem[];
  paused: boolean;
  askFirst: boolean;
  error: string;
}
/** What a unit write answers: the unit as saved, and the snapshot that lists it. */
export interface MemoryUnitWrite {
  unit: MemoryUnit;
  snapshot: MemorySnapshot;
}
/** What accepting a proposal answers: the Personal skill a skill proposal created, if any. */
export interface MemoryProposalAccepted {
  skill: string | null;
  snapshot: MemorySnapshot;
}
/**
 * Everything about a task except its transcript. Published whole whenever run status, pending
 * requests or the queue change; the transcript travels separately as patches so status updates
 * stay small on long conversations.
 */
export interface TaskState {
  task: AgentTask;
  artifacts: Artifact[];
  /** Every pending request of the task's active run, oldest first. */
  requests: PermissionRequest[];
  queue: QueueState;
  /** Context usage and compaction state from the service snapshot and `context.update` events. */
  context: TaskContextState;
}
/** The state plus the current transcript snapshot; returned by `detail` and used to (re)seed a consumer. */
export interface TaskDetail extends TaskState {
  revision: number;
  blocks: Block[];
  /** T6 additive: pending desktop capabilities for waiting-desktop surfacing. */
  capabilities?: {
    id: string;
    capability: string;
    runId: string;
    executionId: string;
    expiresAt: string;
  }[];
}
/** A child session's transcript as the renderer first receives it; patches continue from `revision`. */
export interface ChildTranscriptDetail {
  taskId: string;
  childKey: string;
  revision: number;
  /** The child still runs, so `childTranscript` patches will follow. */
  live: boolean;
  blocks: Block[];
}
export interface AgentSnapshot {
  revision: number;
  connectionId: string;
  commands: CommandDefinition[];
  tasks: AgentTask[];
  /** By task id; only tasks with something to show. */
  activity: Readonly<Record<string, TaskActivity>>;
  /**
   * Localized global shortcut failures by the id the shell knows: a command shortcut that did
   * not register under the shortcut's id (`CommandShortcut.id`), a launch that could not be
   * prepared under the command's id.
   */
  shortcutErrors: Record<string, string>;
  error: string;
}
export type { TaskActivity };
export interface AgentNotice {
  taskId: string;
  text: string;
  kind: 'info' | 'warning' | 'error';
}
export type AgentEvent =
  | { type: 'snapshot'; snapshot: AgentSnapshot }
  | { type: 'task'; state: TaskState }
  | { type: 'transcript'; patch: TranscriptPatch }
  | { type: 'transcriptRecovery'; taskId: string; state: 'loading' | 'failed' }
  | { type: 'childTranscript'; patch: ChildTranscriptPatch }
  | { type: 'memory'; snapshot: MemorySnapshot }
  | { type: 'notice'; notice: AgentNotice };

/** A request to the agent request handler; `AgentRequestSchema` (`request-schema.ts`) defines it. */
export type AgentRequest = Static<typeof AgentRequestSchema>;
export type SubmitRequest = Extract<AgentRequest, { action: 'submit' }>;
/**
 * The text field another app had focused when a command ran from there (its shortcut or the
 * selection toolbar); a write-back output writes the run's answer into it (`AgentBridge.writeText`).
 */
export type WriteTarget = NonNullable<EventPayload<'shortcut.command'>['target']>;
export type TextWriteRequest = CallParams<'text.write'>;
/**
 * The shell's answer to a write: done, or not with its reason: refused (nothing changed), or
 * `interrupted` partway by the user.
 */
export type TextWriteResult = CallResult<'text.write'>;
/**
 * One file pick (`files.pick`): `resources` are the picked files the service stored, `failures`
 * the ones it refused, by basename and reason; both are empty when the user cancelled.
 */
export type PickedFiles = CallResult<'files.pick'>;
/** What the panel's write buttons offer where the person's focus is now (`text.writeOffer`). */
export type WriteOffer = NonNullable<EventPayload<'text.writeOffer'>['offer']>;
export type FocusedWriteRequest = CallParams<'text.writeFocused'>;
/**
 * The panel's writes where the person's focus is now, only in the panel's page under the shell:
 * the shell's latest offer (null while that focus cannot take text or the panel is hidden), and a
 * write the shell captures that field for afresh, answering as `text.write` does.
 */
export interface FocusWriteBridge {
  offer: () => WriteOffer | null;
  onOffer: (listener: () => void) => () => void;
  write: (request: FocusedWriteRequest) => Promise<TextWriteResult>;
}
/** What the progress HUD shows (`commandProgress.show` in the native bridge). */
export type CommandProgressState = CallParams<'commandProgress.show'>['state'];
/**
 * A press on the progress HUD (`commandProgress.action`): cancel or change the values while
 * working, open a notice, or run, edit or close the options card.
 */
export type CommandProgressAction = EventPayload<'commandProgress.action'>;
/** What the island's compose card hands over in place of a missing selection: text and files. */
export type ComposedInput = NonNullable<CommandProgressAction['compose']>;
/**
 * A light command launch, only where the shell hosts the panel's page: a command that writes its
 * answer back runs without the panel, and the shell's progress HUD (its glass status HUD) stands
 * in for it. Each run is keyed by its write target's id (`key`).
 */
export interface LightCommandBridge {
  /**
   * Submits like `AgentBridge.submit`, except that the page's view keeps the task it shows: the
   * new task is held for this run apart from it, so its transcript follows the stream until
   * `release(key)`.
   */
  submit: (key: string, request: Omit<SubmitRequest, 'action'>) => Promise<TaskDetail>;
  release: (key: string) => void;
  /** Shows the HUD of write target `target`, replacing any other one. */
  show: (target: string, state: CommandProgressState) => Promise<void>;
  /** Takes the HUD of `target` away; another target's stays. */
  hide: (target: string) => Promise<void>;
  onAction: (listener: (action: CommandProgressAction) => void) => () => void;
}
export interface PreparedCommand {
  command: CommandDefinition;
  input: TaskInput;
  /**
   * Where this run's answer goes: the command's saved output, unless another was picked for this
   * launch (the shell's options, the input step). It lasts for this run only and is never saved.
   */
  output: CommandOutput;
  notice: string;
  /**
   * The launch expected a capture, and the only one that failed is the selection the command
   * consumes, which was empty (`notice` says so): a launch from the shell asks for the text instead.
   */
  selectionMissing?: true;
  /**
   * The text standing in for the selection was typed on the island's compose card: the app it ran
   * from has no selection, so nothing offers to write over or after one.
   */
  composed?: true;
  /** Present only for a launch from another app that recorded a focused field. */
  target?: WriteTarget;
  /**
   * The command's shortcut that launched it, whose pinned values and overrides the launch starts
   * from (`launchSettings`). The run and every remembering of its values carry it, so the service
   * applies the same overrides and never remembers a pinned value. Absent for any other launch.
   */
  shortcutId?: string;
}
export interface CommandLaunch {
  prepared: PreparedCommand;
  /** Global shortcut presses run without a review step once the input can be used as-is. */
  autoRun: boolean;
  /**
   * The shell asked to offer the command's options first (its shortcut was held): a light launch
   * shows them in the progress HUD's options card and runs from there; any other launch shows
   * the command's input step. Never set together with `autoRun`. A launch whose selection is
   * missing (`PreparedCommand.selectionMissing`) asks for the text on the progress HUD, after the
   * options card when it shows one.
   */
  choose?: true;
  /**
   * The screenshot toolbar launched it on the screenshot just taken: a run that copies its answer
   * runs on the island as well (`startLightCopy`), rather than in the panel.
   */
  fromCapture?: true;
}

export interface AgentBridge {
  get: () => Promise<AgentSnapshot>;
  detail: (taskId: string) => Promise<TaskDetail>;
  saveCommand: (command: CommandDefinition, expectedRevision: number) => Promise<CommandDefinition>;
  deleteCommand: (commandId: string, revision: number) => Promise<void>;
  /**
   * Saves the order of the user's own commands; `commandIds` names each of them once. Rejects when
   * the list changed meanwhile, and the list then reloads with the service's order.
   */
  reorderCommands: (commandIds: string[]) => Promise<void>;
  launch: (commandId: string, prepared?: { input: TaskInput; revision: number }) => Promise<void>;
  /**
   * Prepares a command on text the page holds (a passage selected in a conversation's answers, or
   * a turn's answer), which stands in for the selection the command reads; the clipboard and a
   * screenshot are captured as a command shortcut press captures them, failures becoming the
   * notice. The caller runs it at once when it can be used as-is (`runsAsIs`), else shows its
   * input step. Rejects when `text` is over the capture limit.
   */
  prepareWithText: (commandId: string, text: string) => Promise<PreparedCommand>;
  prepare: (commandId: string) => Promise<PreparedCommand>;
  capture: (source: 'selection' | 'clipboard') => Promise<{ text: string; capturedAt: string }>;
  preview: (
    input: TaskInput,
    command: CommandDefinition | null,
    policy?: RunPolicy | null,
  ) => Promise<RunSnapshot>;
  submit: (request: Omit<SubmitRequest, 'action'>) => Promise<TaskDetail>;
  /** Stops the run; resolves with the queued messages Stop withdrew, never delivered. */
  stop: (taskId: string, runId: string) => Promise<QueueState>;
  /** Stops pending suggestions for this run and publishes its updated task state before resolving. */
  stopNextSteps: (taskId: string, runId: string) => Promise<void>;
  answer: (
    taskId: string,
    runId: string,
    requestId: string,
    answer: PermissionAnswer,
  ) => Promise<void>;
  /** Mid-run input on the active run's Pi session; rejects when the task has no active run. */
  queueMessage: (taskId: string, text: string, mode: 'followUp' | 'steer') => Promise<void>;
  /** Replaces the pending follow-up list (edit / remove); steering messages are not editable. */
  replaceQueue: (taskId: string, followUp: string[]) => Promise<void>;
  setPermissionTier: (taskId: string, tier: PermissionTier) => Promise<void>;
  renameTask: (taskId: string, title: string) => Promise<void>;
  /** Pins the task to the top of the task list, or unpins it; its update time stays. */
  pinTask: (taskId: string, pinned: boolean) => Promise<void>;
  /** Clears the task's unread result (`TaskRun.unread`); its update time stays. */
  markTaskRead: (taskId: string) => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  /**
   * Compacts an idle task's context now. Resolves to null once the service accepts; progress and
   * the outcome arrive as the task's `compaction` block and context state. A refusal (a run is
   * active, nothing to compact) resolves to its code; other failures reject.
   */
  compactTask: (taskId: string, instructions?: string) => Promise<CompactRefusal | null>;
  /** What fills the task's context, by category; the service computes it on each request. */
  contextBreakdown: (taskId: string) => Promise<ContextBreakdown>;
  /**
   * Finds tasks by what was said in their conversations, at most one hit per task, the most
   * recently updated first. Titles and statuses are not searched here; the history matches those.
   */
  searchTasks: (query: TaskSearchQuery) => Promise<TaskSearchResponse>;
  /** Copies the task up to the turn `entryId` starts into a new task; resolves with its id. */
  forkTask: (taskId: string, entryId: string, title?: string) => Promise<{ taskId: string }>;
  /** Lets the user pick files and imports them; the caller reports each refused one. */
  chooseFiles: () => Promise<PickedFiles>;
  /** Offers `content` under the suggested `name` in a save panel; false when cancelled. */
  saveFile: (name: string, content: SaveContent) => Promise<boolean>;
  /** Reads memory; a failed read, or no connection, is reported in the snapshot's `error`. */
  memory: () => Promise<MemorySnapshot>;
  /**
   * Pauses or resumes learning, or turns Ask before saving on or off. Each memory write below
   * resolves after the snapshot it produced has been published as a `memory` event.
   */
  saveMemorySettings: (settings: MemorySettingsRequest) => Promise<MemorySnapshot>;
  /** Creates a unit written in Settings; a missing name is derived from the description. */
  createMemoryUnit: (input: MemoryCreateRequest) => Promise<MemoryUnitWrite>;
  /**
   * Saves the given fields of one unit. Rejects with the service's message when `revision` is
   * stale (the unit changed since it was read) or a field is refused, such as a taken name.
   */
  saveMemoryUnit: (input: MemorySaveRequest) => Promise<MemoryUnitWrite>;
  /** Moves one unit to the memory trash. */
  deleteMemoryUnit: (id: string) => Promise<MemorySnapshot>;
  /** Turns one unit on or off for runs. */
  toggleMemoryUnit: (id: string, enabled: boolean) => Promise<MemorySnapshot>;
  /** Clears a learned unit's New badge once it has been opened. */
  markMemoryUnitReviewed: (id: string) => Promise<MemorySnapshot>;
  /** Applies one proposal; a skill proposal creates that Personal skill and names it. */
  acceptMemoryProposal: (id: string) => Promise<MemoryProposalAccepted>;
  /** Drops one proposal without applying it. */
  dismissMemoryProposal: (id: string) => Promise<MemorySnapshot>;
  artifact: (
    artifactId: string,
    operation: 'open' | 'reveal' | 'copy' | 'locate' | 'attach',
  ) => Promise<FileRef | null>;
  copy: (text: string) => Promise<void>;
  /** Writes a command's answer into the app it ran from (`text.write` in the native bridge). */
  writeText: (request: TextWriteRequest) => Promise<TextWriteResult>;
  openLink: (url: string) => Promise<void>;
  /**
   * Subscribes this window to one child's transcript and returns its current state; while held,
   * `childTranscript` events carry its patches. Pair every call with `releaseChildTranscript`.
   */
  childTranscript: (taskId: string, childKey: string) => Promise<ChildTranscriptDetail>;
  releaseChildTranscript: (taskId: string, childKey: string) => Promise<void>;
  onChange: (listener: (event: AgentEvent) => void) => () => void;
  onLaunch: (listener: (launch: CommandLaunch) => void) => () => void;
  onCommandSession: (listener: (session: CommandSession) => void) => () => void;
  onAutomationSession: (listener: (automation: AutomationSessionTarget) => void) => () => void;
  onExtensionSession: (listener: (session: ExtensionSession) => void) => () => void;
  /** Present only in the panel's page under the native shell. */
  light?: LightCommandBridge;
  /** Present only in the panel's page under the native shell. */
  focusWrite?: FocusWriteBridge;
  /**
   * Remembers `values` as where command `commandId`'s next run starts, without running it (the
   * person changed them on its input step or options card). Present under the native shell.
   */
  rememberArguments?: (
    commandId: string,
    values: ArgumentValues,
    /** The launching shortcut (`PreparedCommand.shortcutId`), whose pinned keys stay as they were. */
    shortcutId?: string,
  ) => Promise<void>;
}
