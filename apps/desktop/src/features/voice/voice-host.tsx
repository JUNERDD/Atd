import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { VoiceSettings } from '@atd/agent-contracts';
import { useTranslation } from 'react-i18next';
import { isActive } from '../../client/agent/task-schema';
import { messageOf } from '../../lib/errors';
import { showErrorToast, showToast } from '../../components/toast-store';
import { isWindowVisible } from '../../window-state';
import { agentApi, useTaskDetail } from '../agent/use-agent';
import { restoreWithdrawnQueue } from '../agent/use-withdrawn-queue';
import type { useTaskPanel } from '../agent/use-task-panel';
import { ApprovalInterceptorContext } from '../agent/transcript/approval-interceptor';
import { useConversationControls } from '../agent/transcript/conversation-controls';
import { DraftReviewScope } from '../agent/transcript/draft-review';
import { CallSession } from './call-session';
import { FullCall } from './call-view';
import { VoiceEntry } from './voice-context';
import {
  destination,
  type CallAgentBridge,
  type Destination,
  type VoiceContext,
} from './spoken-turn';
import { PanelAsk } from './panel-ask';
import { AskRecorder } from './use-ask-recorder';
import { useTaskVoiceNavigation } from './use-task-voice-navigation';

type Panel = ReturnType<typeof useTaskPanel>;
type Props = Pick<Panel, 'bound' | 'policy' | 'openTask'> & {
  children: ReactNode;
  settings: VoiceSettings | undefined;
  canRestore: boolean;
};
type Jump = { taskId: string; runId: string };
type ActiveAsk = { target: Destination; recorder: AskRecorder };

function callAgentBridge(): CallAgentBridge | null {
  const agent = window.desktop?.agent;
  if (
    !agent?.holdTaskDetail ||
    !agent.submitHeld ||
    !agent.releaseTaskHold ||
    !agent.voiceNavigation
  )
    return null;
  return {
    submitHeld: agent.submitHeld,
    releaseTaskHold: agent.releaseTaskHold,
    voiceNavigation: agent.voiceNavigation,
  };
}

function TaskJump({ jump, clear }: { jump: Jump; clear: () => void }) {
  const controls = useConversationControls();
  const { t } = useTranslation('voice');
  useEffect(() => {
    if (controls?.taskId !== jump.taskId) return;
    const entry = controls.prompts.find((prompt) => prompt.runId === jump.runId);
    if (!entry) return;
    controls.show(entry.turnId);
    clear();
  }, [controls, clear, jump]);
  useEffect(() => {
    const timer = setTimeout(() => {
      showToast({ kind: 'info', text: t('call.unlocated') });
      clear();
    }, 8000);
    return () => clearTimeout(timer);
  }, [clear, jump, t]);
  return null;
}

function LiveCall({
  call,
  show,
  isFullCallOpen,
}: {
  call: CallSession;
  show: (taskId: string, runId?: string) => void;
  isFullCallOpen: () => boolean;
}) {
  const taskId = useSyncExternalStore(call.subscribe, () => call.snapshot().taskId);
  const collapsed = useSyncExternalStore(call.subscribe, () => call.snapshot().collapsed);
  const { detail } = useTaskDetail(taskId, 0, null, call.key);
  useEffect(() => {
    if (detail) call.follow(detail);
  }, [call, detail]);
  const run = detail?.task.runs.at(-1);
  const open = useCallback(
    (runId?: string) => {
      if (!taskId) return;
      call.control('collapse');
      show(taskId, runId ?? run?.id);
    },
    [call, taskId, show, run?.id],
  );
  if (collapsed) return null;
  const stop = () => {
    if (!run || !taskId || !isActive(run.status)) return;
    void agentApi()
      .stop(taskId, run.id)
      .then((unsent) => restoreWithdrawnQueue({ taskId, runId: run.id, unsent }))
      .catch(showErrorToast);
  };
  return (
    <FullCall
      call={call}
      open={open}
      active={isActive(run?.status)}
      stop={stop}
      isFullCallOpen={isFullCallOpen}
    />
  );
}

const idle = () => () => {};
export function VoiceHost({ settings, bound, policy, children, openTask, canRestore }: Props) {
  const { t } = useTranslation('voice');
  const bridge = window.desktop?.voice;
  const callAgent = callAgentBridge();
  const [call, setCall] = useState<CallSession | null>(null);
  const current = useRef<CallSession | null>(null);
  const last = useRef<{ sessionId: string; taskId: string } | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  const [ask, setAsk] = useState<ActiveAsk | null>(null);
  const askRef = useRef<AskRecorder | null>(null);
  const approval = useTaskVoiceNavigation(
    bound,
    call || ask ? undefined : callAgent?.voiceNavigation,
  );
  const clear = useCallback(() => setJump(null), []);
  const show = useCallback(
    (taskId: string, runId?: string) => {
      openTask(taskId);
      setJump(runId ? { taskId, runId } : null);
    },
    [openTask],
  );
  const full = useSyncExternalStore(call?.subscribe ?? idle, () =>
    call ? !call.snapshot().collapsed : false,
  );
  const fullRef = useRef(full);
  useLayoutEffect(() => {
    fullRef.current = full;
  }, [full]);
  const isFullCallOpen = useCallback(() => fullRef.current, []);
  const busy = bound.hidden || bound.unsaved || Boolean(bound.taskId && !bound.task);
  const target = destination(bound, policy);
  const restore = useRef({ taskId: bound.taskId, allowed: canRestore && !busy });
  useLayoutEffect(() => {
    restore.current = { taskId: bound.taskId, allowed: canRestore && !busy };
  }, [bound.taskId, canRestore, busy]);

  function start(context?: VoiceContext) {
    if (!bridge || !callAgent) return;
    if (current.current) {
      if (!context) current.current.control('expand');
      return;
    }
    if (!settings?.call && (!context || settings)) {
      showToast({ kind: 'info', text: t('call.setup') });
      void window.desktop?.settings.openSection('voice').catch(showErrorToast);
      return;
    }
    if (!context && busy) return showErrorToast(t('call.busy'));
    last.current = null;
    const session = new CallSession(
      bridge,
      callAgent,
      context ? { taskId: null, expectedRunId: null, policy: null, queue: 'idle' } : target,
      context ?? {},
      Boolean(context),
      (error) => {
        if (current.current !== session) return;
        const { taskId, request, results, page, collapsed } = session.snapshot();
        const sessionId = session.binding?.sessionId;
        if (sessionId && taskId) last.current = { sessionId, taskId };
        current.current = null;
        setCall(null);
        if (!error) return;
        const runId = request?.runId ?? results[page]?.runId;
        const panel = restore.current;
        if (
          taskId &&
          runId &&
          !collapsed &&
          panel.allowed &&
          isWindowVisible() &&
          (!panel.taskId || panel.taskId === taskId)
        ) {
          show(taskId, runId);
          return showErrorToast(error, { recordBreadcrumb: false });
        }
        // A failed connection cannot take over a draft, a newly selected task or
        // the hidden panel. Keep the original task reachable from the error.
        showToast({
          kind: 'error',
          text: messageOf(error),
          ...(taskId && runId
            ? { action: { label: t('call.open'), run: () => show(taskId, runId) } }
            : {}),
        });
      },
    );
    current.current = session;
    setCall(session);
  }

  const incoming = useEffectEvent((context: VoiceContext) => start(context));
  useLayoutEffect(() => {
    if (!bridge) return;
    const off = bridge.incoming(incoming);
    const stop = bridge.listen((event) => {
      if (event.kind !== 'action' || event.action !== 'open' || !event.taskId) return;
      const live = current.current;
      const sessionId = live ? live.binding?.sessionId : last.current?.sessionId;
      const taskId = live ? live.snapshot().taskId : last.current?.taskId;
      if (sessionId === event.sessionId && taskId === event.taskId) show(taskId, event.runId);
    });
    return () => {
      off();
      stop();
    };
  }, [bridge, show]);
  useEffect(
    () => () => {
      current.current?.end();
      askRef.current?.close('cancel');
      askRef.current = null;
    },
    [],
  );

  const closeAsk = useCallback(() => {
    askRef.current?.close('cancel');
    askRef.current = null;
    setAsk(null);
  }, []);

  const one = () => {
    if (!bridge || !callAgent || !settings) return;
    if (call || askRef.current || busy) {
      showErrorToast(t('call.busy'));
      return;
    }
    const recorder = new AskRecorder(bridge, target);
    askRef.current = recorder;
    setAsk({ target, recorder });
  };
  const entry =
    callAgent && bridge ? { phone: () => start(), active: Boolean(call), ask: one } : null;
  return (
    <DraftReviewScope>
      <VoiceEntry value={entry}>
        <div className="voice-panel" inert={full} aria-hidden={full}>
          <ApprovalInterceptorContext value={approval}>{children}</ApprovalInterceptorContext>
        </div>
        {call && <LiveCall call={call} show={show} isFullCallOpen={isFullCallOpen} />}
        {jump && <TaskJump jump={jump} clear={clear} />}
        {ask && bridge && callAgent && settings && (
          <PanelAsk
            bridge={bridge}
            agent={callAgent}
            recorder={ask.recorder}
            settings={settings}
            target={ask.target}
            current={target}
            onClose={closeAsk}
            show={show}
          />
        )}
      </VoiceEntry>
    </DraftReviewScope>
  );
}
