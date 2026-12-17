import { useContext, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUp, Square } from 'lucide-react';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import type { ShortcutBindings } from '../client/settings-contract';
import {
  DEFAULT_SHORTCUTS,
  MAX_ANSWER_CHARS,
  type AppCapabilityConsent,
  type TaskContextState,
} from '@atd/agent-contracts';
import type { AgentTask, RunStatus } from '../client/agent/task-schema';
import { isActive } from '../client/agent/task-schema';
import type { PermissionRequest } from '../client/agent/permission-schema';
import { EMPTY_QUEUE, type Block, type QueueState } from '../client/agent/transcript-schema';
import type { Connection, ModelReference } from '../client/providers/schema';
import type { RunPolicy } from '../client/agent/run-policy';
import { normalizeDraft, type ComposerDraft } from '../features/composer-editor/draft';
import { draftFiles } from '../features/composer-editor/draft-attachments';
import type { ComboboxAria } from '../features/composer-editor/editor-state';
import { useComposerEditor } from '../features/composer-editor/use-composer-editor';
import { useQuickCommandIds, type QuickActions } from '../features/quick-panel/quick-commands';
import { QuickPanelHost } from '../features/quick-panel/quick-panel-host';
import type { TriggerState } from '../features/quick-panel/trigger';
import { isQuickPanelOpen, type QuickPanelHandle } from '../features/quick-panel/use-quick-panel';
import { VoiceInputButton } from './voice-input-button';
import { useDictation } from '../features/voice/use-dictation';
import { VoiceEntry } from '../features/voice/voice-context';
import { IconButton } from './icon-button';
import { ComposerAttachMenu } from './composer-attach-menu';
import { ComposerConfiguration } from './composer-configuration';
import { useComposerDispatch, type ComposerDispatch } from './composer-dispatch';
import { ComposerPopover } from './composer-popover';
import { useComposerAttach } from './use-composer-attach';
import { useComposerSubmission } from './use-composer-submission';
import { useOverlayFooter } from './use-overlay-footer';
import type { PanelAliasState } from '../features/agent/use-panel-aliases';
import { VisionNotice } from '../features/agent/vision-notice';
import { compactBlock } from '../features/agent/compaction/compact-availability';
import { useCompactTask } from '../features/agent/compaction/use-compact-task';
import './composer.css';

export interface ComposerProps {
  policy: RunPolicy;
  onPolicyChange: (policy: RunPolicy) => void;
  draft: ComposerDraft;
  onChange: (draft: ComposerDraft) => void;
  onSubmit: () => Promise<unknown>;
  /** Resolves with the queued messages Stop withdrew; they return to the draft. */
  onStop?: (() => Promise<QueueState>) | undefined;
  status?: RunStatus | undefined;
  pending?: boolean;
  followup?: boolean;
  shortcuts?: ShortcutBindings;
  connections: Connection[];
  model: ModelReference | null;
  aliasState?: PanelAliasState | undefined;
  onOpenSettings: () => void;
  taskId?: string | null;
  task?: AgentTask | null;
  /** `taskId` is a new chat the service has not created yet, so it has no task (`task`) yet. */
  unsaved?: boolean;
  requests?: PermissionRequest[];
  /** Capability consents apps wait on, answered in the HITL view of any conversation. */
  consents?: readonly AppCapabilityConsent[];
  queue?: QueueState;
  /** The open task's transcript; the progress pill above the input derives from it. */
  blocks?: readonly Block[] | undefined;
  /** The open task's context usage: the usage ring, `/compact`, and the pill's compacting part. */
  context?: TaskContextState | null;
  /** Panel actions the `/new` and `/history` quick commands run. */
  quickActions: QuickActions;
  /** Snapshot tasks: `@` conversations and recently attached files. */
  tasks: readonly AgentTask[];
  /** The panel body below the header, which the composer's popovers must not leave. */
  overlayBoundary: Element | null;
  /**
   * Hides the composer without unmounting it, while a read-only view (a subagent's transcript)
   * covers the task: the draft, the open popover state and the focus-return target survive.
   */
  hidden?: boolean;
  /** A new chat's send under way: a captured draft fades while the live draft awaits the result. */
  dispatch?: ComposerDispatch | null;
}

const NO_BLOCKS: readonly Block[] = [];

function pendingInputOf(requests: PermissionRequest[]) {
  return requests.find((request) => request.kind === 'input');
}

function joinDraft(current: string, incoming: string) {
  return current.trim() ? `${current}\n${incoming}` : incoming;
}

export function Composer({
  draft,
  onChange,
  onSubmit,
  onStop,
  status,
  pending = false,
  followup = false,
  shortcuts = DEFAULT_SHORTCUTS,
  connections,
  model,
  aliasState,
  onOpenSettings,
  policy,
  onPolicyChange,
  taskId = null,
  task = null,
  unsaved = false,
  requests = [],
  consents,
  queue = EMPTY_QUEUE,
  blocks = NO_BLOCKS,
  context = null,
  quickActions,
  tasks,
  overlayBoundary,
  hidden = false,
  dispatch = null,
}: ComposerProps) {
  const { t } = useTranslation('panel');
  const footerRef = useOverlayFooter<HTMLElement>();
  const [trigger, setTrigger] = useState<TriggerState | null>(null);
  const [aria, setAria] = useState<ComboboxAria | null>(null);
  // Bumped by `/queue`: the popover reopens whenever the count changes.
  const [queueRecall, setQueueRecall] = useState(0);
  const panel = useRef<QuickPanelHandle>(null);
  const { compact } = useCompactTask();
  const quickCommands = useQuickCommandIds();
  const files = draftFiles(draft);
  const active = isActive(status);
  const locked = status === 'stopping' || status === 'queued';
  // Harmless fallback: the popover owns the primary answer path (chips + free text), but Enter in
  // the composer still answers a pending input for typists. Both call the same request-scoped
  // `answer`, so the first success retires the request and the other path goes idle.
  const pendingInput = active && !locked ? pendingInputOf(requests) : undefined;
  const pendingRequest = active && requests.length > 0;
  const waiting =
    requests.length > 0 || (taskId !== null && queue.steering.length + queue.followUp.length > 0);
  // The IPC limits: an answer takes MAX_ANSWER_CHARS characters, a message or queued follow-up 100000.
  const limit = pendingInput ? MAX_ANSWER_CHARS : 100000;
  const label = active
    ? status === 'stopping'
      ? t('composer.stopping')
      : status === 'queued'
        ? t('composer.cancelStarting')
        : pendingRequest
          ? t('composer.stopAndDecline')
          : t('composer.stop')
    : t('composer.send');
  const stopDisabled = pending || status === 'stopping' || !onStop;
  const platform = window.desktop?.platform ?? 'web';
  /** Plain-text edits from outside the editor; chips they break are dropped. */
  const setText = (text: string) => onChange(normalizeDraft({ ...draft, text }));
  const submission = useComposerSubmission({
    draft,
    files,
    onChange,
    onSubmit,
    onStop,
    taskId,
    active,
    locked,
    pending,
    stopDisabled,
    pendingInput,
    pendingRequest,
    limit,
  });
  const placeholder = pendingInput
    ? t('composer.answerPlaceholder')
    : pendingRequest
      ? t('composer.interjectPlaceholder')
      : followup
        ? t('composer.followUpPlaceholder')
        : t('composer.placeholder');
  const editor = useComposerEditor({
    draft,
    onChange,
    onTrigger: setTrigger,
    onSend: () => void submission.send(visible, voice.sendVisible),
    // Queued messages and answers are plain text, so a run in progress keeps pastes as text.
    onPasteText: (text, textRoom) => !active && pasteText(text, textRoom),
    panel,
    shortcuts,
    platform,
    quickCommands,
    locked,
    limit,
    label: t('composer.promptLabel'),
    placeholder,
    aria,
  });
  const { container, commands, expanded } = editor;
  const inCall = useContext(VoiceEntry)?.active;
  const unavailable =
    hidden || locked || submission.sending || pending || !window.desktop?.voice || !!inCall;
  const voice = useDictation(editor, taskId ?? 'new', unavailable);
  const visible = voice.preview ?? draft;
  const sendDisabled = submission.isSendDisabled(visible);
  const disabled = active ? stopDisabled : sendDisabled;
  const { room, attach, pasteText } = useComposerAttach(draft, commands);
  const surface = useComposerDispatch(dispatch, expanded);
  return (
    <footer ref={footerRef} className="panel-footer overlay-footer" hidden={hidden}>
      <form
        className="composer"
        aria-label={followup ? t('composer.followUpForm') : t('composer.newTaskForm')}
        onSubmit={(event) => {
          event.preventDefault();
          void submission.send(visible, voice.sendVisible);
        }}
      >
        <ComposerPopover
          requests={requests}
          consents={consents}
          queue={queue}
          taskId={taskId}
          queueDisabled={locked || submission.sending}
          recall={queueRecall}
          // Hidden, a new approval still reaches the pill; its popover opens once shown again.
          hidden={hidden}
          suppressed={isQuickPanelOpen(trigger, active)}
          blocks={blocks}
          // A queued run has not started, so the latest reply still belongs to the last run.
          live={active && status !== 'queued'}
          compacting={context?.compacting ?? false}
          onEditQueued={(text) => setText(joinDraft(draft.text, text))}
          boundary={overlayBoundary}
        >
          <div className="composer-surface glass-control surface-glass" {...surface}>
            <ScrollArea
              className="composer-input-scroll"
              viewportClassName="max-h-[inherit]"
              barInset="flush"
            >
              <div ref={container} className="composer-input" />
            </ScrollArea>
            <ComposerAttachMenu
              disabled={locked}
              running={active}
              room={room}
              attach={attach}
              onMention={commands.insertMention}
            />
            <div className="composer-actions">
              {window.desktop?.voice && <VoiceInputButton {...voice} disabled={unavailable} />}
              <IconButton
                label={label}
                className="composer-send"
                variant="default"
                tooltipSide="top"
                disabled={disabled}
                onClick={() => void submission.act(visible, voice.sendVisible)}
              >
                {active ? <Square className="size-3 fill-current" /> : <ArrowUp />}
              </IconButton>
            </div>
          </div>
        </ComposerPopover>
        <QuickPanelHost
          anchorRef={surface.ref}
          trigger={trigger}
          running={active}
          pending={waiting}
          editor={commands}
          handleRef={panel}
          onAriaChange={setAria}
          actions={{
            ...quickActions,
            openSettings: onOpenSettings,
            showQueue: () => setQueueRecall((count) => count + 1),
            compact: (instructions) => {
              if (taskId) void compact(taskId, instructions);
            },
          }}
          compact={compactBlock(task, context)}
          policy={policy}
          onPolicyChange={onPolicyChange}
          connections={connections}
          model={model}
          aliasState={aliasState}
          attachmentCount={files.length}
          taskId={taskId}
          tasks={tasks}
          boundary={overlayBoundary}
        />
        <VisionNotice className="px-2" files={files} connections={connections} model={model} />
        <ComposerConfiguration
          connections={connections}
          model={model}
          aliasState={aliasState}
          onOpenSettings={onOpenSettings}
          policy={policy}
          onPolicyChange={onPolicyChange}
          taskId={taskId}
          task={task}
          unsaved={unsaved}
          context={context}
        />
      </form>
    </footer>
  );
}
