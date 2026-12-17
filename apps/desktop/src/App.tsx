import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TooltipProvider } from '@atd/ui/components/tooltip';
import { VoiceHost } from './features/voice/voice-host';
import { Composer } from './components/composer';
import { captureComposerContent } from './components/composer-content';
import { FileDropOverlay } from './components/file-drop-overlay';
import { ToastHost } from './components/toast';
import { useAppLanguage } from './i18n/use-app-language';
import { useGlowEffects } from './theme/glow-effects';
import { useAppTheme } from './theme/plugin-theme/apply';
import { useNewTaskRequest } from './features/agent/use-new-task-request';
import { focusPanelInput, showPanel } from './features/agent/use-panel-window';
import { useScreenshotShortcut } from './features/agent/use-screenshot-shortcut';
import { useSelectionAsk } from './features/agent/use-selection-ask';
import { useTaskPanel } from './features/agent/use-task-panel';
import { PanelSectionSuspense } from './features/agent/panel-section-suspense';
import { chooseOrRunCommand } from './features/agent/plugin-command-run';
import {
  AppsView,
  CommandInput,
  preloadPanelView,
  TaskHistory,
  TaskStage,
} from './features/agent/panel-view-loaders';
import { openCommandSettings } from './features/commands/open-command-settings';
import { ConversationPlaceholder } from './features/agent/transcript/transcript-placeholder';
import {
  SubagentContext,
  useSubagentContextValue,
} from './features/agent/transcript/subagent-context';
import { PanelHeader } from './features/agent/panel-header';
import { useNewChat } from './features/agent/use-new-chat';
import { useNextStepsHost } from './features/agent/next-steps/use-next-steps-host';
import { WaitingGlow } from './features/agent/waiting-glow/waiting-glow';
import { WelcomePresence } from './features/agent/welcome-presence';
import { MessageFlight } from './features/agent/message-flight';
import { SideChatContext, sideChatItems } from './features/agent/side-chat/side-chats';
import { useApps } from './features/apps/use-apps';
import { useConsentArrivals } from './features/apps/use-consent-arrivals';
import { HomeView } from './features/home-screen/home-view';
import { useHomeKeys } from './features/home-screen/use-home-keys';
import { ServiceBanner } from './features/service/service-banner';
import { ServiceStarting } from './features/service/service-starting';
import { useServiceStarting } from './features/service/use-service-starting';
import { MAX_ATTACHMENTS, type QuoteSource } from '@atd/agent-contracts';
import type { AgentSnapshot } from './client/agent/bridge';
import type { Block } from './client/agent/transcript-schema';
import { appendChip, isEmptyDraft, quoteChip } from './features/composer-editor/draft';
import { ComposerLeaveContext } from './features/composer-editor/use-composer-editor';
import { draftFiles } from './features/composer-editor/draft-attachments';
import type { FileRef } from './client/agent/task-schema';
import { PanelModalHost } from './features/panel-modals/panel-modal-host';
import { PluginViewLayer } from './features/plugins/host-view/plugin-view-layer';
import { renderPluginSurfaceTool } from './features/plugins/surfaces/surface-tool-renderer';
import { PluginToolRendererContext } from './features/agent/transcript/plugin-tool-renderer';
import './features/agent/agent.css';

const NO_BLOCKS: Block[] = [];
const NO_ACTIVITY: AgentSnapshot['activity'] = {};

export function App() {
  const { t } = useTranslation('panel');
  const { t: tApps } = useTranslation('apps');
  const {
    agent,
    snapshot,
    view,
    setView,
    taskId,
    prepared,
    setPrepared,
    pending,
    current,
    child,
    side,
    draftKey,
    draftRevision,
    draft,
    shortcuts,
    newTask,
    openTask,
    remember,
    createApp,
    openSettings,
    changeDraft,
    chooseCommand,
    submit,
    title,
    policy,
    changePolicy,
    model,
    bound,
    requests,
  } = useTaskPanel();
  useAppLanguage(snapshot?.language);
  const glow = useGlowEffects(snapshot?.glowEffects);
  useAppTheme(snapshot);
  const starting = useServiceStarting();
  const { root: homeRoot, leave: leaveComposer } = useHomeKeys(view === 'new');
  const subagents = useSubagentContextValue(
    (view === 'task' && current.detail?.blocks) || NO_BLOCKS,
    requests,
    child.open,
  );
  // The HUD above the composer lists the conversation's side chats and opens them over it.
  const conversationId = view === 'task' ? taskId : null;
  const tasks = agent.snapshot?.tasks;
  const sideChats = useMemo(
    () =>
      conversationId
        ? {
            items: sideChatItems(tasks ?? [], conversationId),
            current: side.taskId,
            open: side.open,
          }
        : null,
    [conversationId, tasks, side.taskId, side.open],
  );
  const [panelBody, setPanelBody] = useState<HTMLDivElement | null>(null);
  // A stable attach callback, so streamed patches leave the transcript's memoized turns alone; it
  // appends to the draft as of the latest commit.
  const latestDraft = useRef({ draft, changeDraft });
  useLayoutEffect(() => {
    latestDraft.current = { draft, changeDraft };
  });
  const attachToDraft = useCallback((file: FileRef) => {
    const latest = latestDraft.current;
    latest.changeDraft(appendChip(latest.draft, { kind: 'file', file }));
  }, []);
  // The views without a composer give way to the new conversation, whose draft they share, and the
  // views covering it close: subagent views, and a side chat whose command has not started (a
  // started one's composer takes what arrives). The composer then takes focus, so the side chat
  // returns none.
  const showComposer = () => {
    if (side.child.childKey) side.child.close();
    if (side.view && side.view.phase !== 'task') side.dismiss();
    if (child.childKey) child.close();
    if (view === 'history' || view === 'apps' || view === 'input') setView('new');
  };
  useScreenshotShortcut({ draft, changeDraft, showComposer });
  // An app waits on its capability consent, which the composer's HITL view asks for.
  const { consents } = useApps();
  useConsentArrivals(consents, () => {
    showComposer();
    void showPanel();
  });
  // A quote lands as a chip after the draft's content with the caret after it: the editor takes an
  // outside draft in its layout effect with the caret at the end, before the next frame.
  const quoteToDraft = useCallback((markdown: string, source: QuoteSource | undefined) => {
    const latest = latestDraft.current;
    latest.changeDraft(appendChip(latest.draft, quoteChip(markdown, source)));
    requestAnimationFrame(focusPanelInput);
  }, []);
  useSelectionAsk({ quote: (markdown) => quoteToDraft(markdown, undefined), showComposer });
  useNewTaskRequest(newTask);
  // Declared outside the JSX, where the compiler memoizes each on its own inputs: the header and
  // the composer then keep them while streamed patches render the panel again.
  const openSettingsWindow = () => void openSettings();
  const toggleView = (next: 'history' | 'apps') => setView(view === next ? 'new' : next);
  // A new chat's message travels from the welcome's composer into its conversation, and the light
  // behind the composer marks its first reply; a drill-in or a side chat over the conversation is a
  // different conversation's view.
  const newChat = useNewChat({
    sending: pending,
    unsaved: current.unsaved,
    view,
    taskId,
    detail: current.detail,
    covered: child.childKey !== null || side.view !== null,
  });
  // The welcome's draft lifts out of the composer as its send starts.
  const submitDraft = () => {
    if (view === 'new') newChat.depart(captureComposerContent(panelBody));
    return submit();
  };
  // Suggested next steps fill or send this conversation's draft, or open a new conversation.
  const nextSteps = useNextStepsHost({
    settings: snapshot,
    draftKey,
    draft,
    changeDraft,
    newTask,
    submit: submitDraft,
  });
  const quickActions = {
    newTask,
    openHistory: () => setView('history'),
    // A prompt command the quick panel lists opens its input step, as the launch row's do.
    chooseCommand: (id: string) => void chooseCommand(id),
  };
  if (view !== 'new') preloadPanelView(view);
  return (
    <TooltipProvider delayDuration={350}>
      <main className="task-panel" aria-label={t('header.panelLabel')} data-figma-node="336:1149">
        <VoiceHost
          settings={snapshot?.voice}
          bound={bound}
          policy={policy}
          openTask={openTask}
          canRestore={(view === 'new' || view === 'task') && !side.view && isEmptyDraft(draft)}
        >
          {/* Until the service first settles nothing in the panel can work, so the loading takes the
            whole panel. macOS keeps its native traffic lights over it. */}
          {starting ? (
            <ServiceStarting />
          ) : (
            <>
              <PanelHeader
                view={view}
                taskId={taskId}
                title={title}
                task={view === 'task' && !current.unsaved ? (current.detail?.task ?? null) : null}
                context={view === 'task' ? (current.detail?.context ?? null) : null}
                onNewTask={newTask}
                onToggleView={toggleView}
                onOpenSettings={openSettingsWindow}
              />
              {/* Everything below the header; composer overlays stay inside it. */}
              <div ref={setPanelBody} className="panel-body">
                {glow && (view === 'new' || view === 'task') && (
                  <WaitingGlow phase={newChat.waitPhase} />
                )}
                <ServiceBanner onOpenSettings={openSettingsWindow} />
                <WelcomePresence shown={view === 'new'} {...newChat.welcome}>
                  <HomeView
                    ref={homeRoot}
                    commands={agent.snapshot?.commands ?? []}
                    tasks={agent.snapshot?.tasks ?? []}
                    activity={agent.snapshot?.activity ?? NO_ACTIVITY}
                    homeEmpty={snapshot?.homeEmpty ?? null}
                    onOpenTask={openTask}
                    onChooseCommand={(id) =>
                      chooseOrRunCommand(agent.snapshot?.commands ?? [], id, chooseCommand)
                    }
                  />
                </WelcomePresence>
                {view === 'history' && (
                  <PanelSectionSuspense kind="history" label={t('header.tasks')}>
                    <TaskHistory tasks={agent.snapshot?.tasks ?? []} onChoose={openTask} />
                  </PanelSectionSuspense>
                )}
                {view === 'apps' && (
                  <PanelSectionSuspense kind="apps" label={tApps('panel.label')}>
                    <AppsView onCreate={createApp} onOpenTask={openTask} />
                  </PanelSectionSuspense>
                )}
                {view === 'input' && prepared && (
                  <PanelSectionSuspense kind="input" label={prepared.command.name}>
                    <CommandInput
                      key={prepared.command.id}
                      prepared={prepared}
                      onChange={(input) => setPrepared({ ...prepared, input })}
                      onOutputChange={(output) => setPrepared({ ...prepared, output })}
                      policy={policy}
                      onRun={submitDraft}
                      onOpenSettings={() => void openCommandSettings(prepared.command.id)}
                      pending={pending}
                      connections={snapshot?.connections ?? []}
                      model={model}
                    />
                  </PanelSectionSuspense>
                )}
                {view === 'task' && (
                  <div className="task-stage" {...newChat.stage}>
                    {current.detail ? (
                      <Suspense
                        fallback={
                          <ConversationPlaceholder label={t('header.loadingConversation')} />
                        }
                      >
                        <PluginToolRendererContext value={renderPluginSurfaceTool}>
                          <TaskStage
                            detail={current.detail}
                            subagents={subagents}
                            child={child}
                            side={side}
                            requests={requests}
                            policy={policy}
                            pending={pending}
                            connections={snapshot?.connections ?? []}
                            model={model}
                            nextSteps={nextSteps}
                            onAttach={attachToDraft}
                            onNewTask={newTask}
                            onOpenTask={openTask}
                            onRemember={remember}
                            onQuote={quoteToDraft}
                          />
                        </PluginToolRendererContext>
                      </Suspense>
                    ) : (
                      <ConversationPlaceholder label={t('header.loadingConversation')} />
                    )}
                  </div>
                )}
                {/* The composer serves the side chat's task while one shows, with its subagents; on
                  the home its ↑/↓ reach the launch row and the task cards. */}
                {(view === 'new' || view === 'task') && (
                  <SubagentContext value={side.taskId ? side.subagents : subagents}>
                    <SideChatContext value={sideChats}>
                      <ComposerLeaveContext value={leaveComposer}>
                        <Composer
                          key={`composer-${newChat.composerKey(draftKey)}-${draftRevision}`}
                          {...bound}
                          draft={draft}
                          policy={policy}
                          onPolicyChange={changePolicy}
                          onChange={changeDraft}
                          onSubmit={submitDraft}
                          pending={pending}
                          followup={view === 'task'}
                          shortcuts={shortcuts}
                          connections={snapshot?.connections ?? []}
                          model={model}
                          onOpenSettings={openSettingsWindow}
                          consents={consents}
                          quickActions={quickActions}
                          tasks={agent.snapshot?.tasks ?? []}
                          overlayBoundary={panelBody}
                          dispatch={newChat.dispatch}
                        />
                      </ComposerLeaveContext>
                    </SideChatContext>
                  </SubagentContext>
                )}
                <PluginViewLayer taskId={conversationId} onOpenTask={openTask} />
                {/* Dropped files land in the draft whichever view is open. */}
                <FileDropOverlay room={MAX_ATTACHMENTS - draftFiles(draft).length} />
                {newChat.flight && <MessageFlight {...newChat.flight} root={panelBody} />}
              </div>
            </>
          )}
          <PanelModalHost snapshot={snapshot} view={view} ready={!starting} />
        </VoiceHost>
        <ToastHost top={65} />
      </main>
    </TooltipProvider>
  );
}
