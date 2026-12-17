import { isLegacyAppId, isStandaloneSurfaceType, type SpokenOpen } from '@atd/agent-contracts';
import type { AgentBridge } from '../../client/agent/bridge';
import type { TaskRun } from '../../client/agent/task-schema';
import { showErrorToast } from '../../components/toast-store';
import i18n from '../../i18n';
import { agentApi } from '../agent/use-agent';
import { presentPluginPane, type PresentationState } from '../plugins/host-view/plugin-view-store';

/** A live call collapses to reveal the panel. An explicit approval in the original
 * task is valid only while the panel is already in front. */
type Origin = (() => void) | { fromTask: true; begin: (kind: 'pane' | 'window') => boolean };

async function present(
  taskId: string,
  open: SpokenOpen,
  signal: AbortSignal,
  origin: Origin,
): Promise<PresentationState> {
  const { pluginId, destination, pluginRevision, text } = open;
  const command = (await agentApi().get()).commands.find((c) => c.id === open.commandId);
  const desktop = window.desktop;
  if (signal.aborted) return 'closed';
  if (
    !desktop ||
    !command?.enabled ||
    command.revision !== open.revision ||
    command.pluginId !== pluginId ||
    command.dispatch !== open.dispatch ||
    command[open.dispatch] !== destination
  )
    return 'failed';

  const context = text.trim() ? { text } : {};
  const reveal = async () => {
    if (typeof origin !== 'function') return origin.begin('pane');
    origin();
    await desktop.show();
    return !signal.aborted;
  };
  if (open.dispatch === 'view') {
    if (!(await reveal())) return 'closed';
    return presentPluginPane(
      {
        kind: 'view',
        target: { pluginId, view: destination, context, expectedRevision: pluginRevision },
      },
      command.name,
      taskId,
      pluginRevision,
      signal,
    );
  }

  // Only overlay documents can receive context. Standalone windows use the shell's
  // verified navigation result and never receive the transcript or the task binding.
  if (!desktop.service || isLegacyAppId(pluginId)) return 'failed';
  const description = await desktop.service.describePluginSurface(pluginId, destination);
  if (signal.aborted) return 'closed';
  if (
    description.state !== 'ready' ||
    description.pluginId !== pluginId ||
    description.surface !== destination ||
    description.revision !== pluginRevision
  )
    return 'failed';
  if (description.type === 'overlay') {
    if (!(await reveal())) return 'closed';
    return presentPluginPane(
      { kind: 'surface', target: { pluginId, surface: destination, context } },
      description.title ?? command.name,
      taskId,
      pluginRevision,
      signal,
    );
  }
  const surfaces = desktop.pluginSurfaces;
  if (!isStandaloneSurfaceType(description.type) || !surfaces || text) return 'failed';
  if (typeof origin === 'function') origin();
  else if (!origin.begin('window')) return 'closed';
  if (signal.aborted) return 'closed';
  const { operationId } = open;
  const cancel = () => {
    // The shell also checks its own deadline and panel identity if the bridge closes.
    void surfaces.cancelOpening({ operationId }).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await surfaces.open({
      pluginId,
      surface: destination,
      expectedRevision: pluginRevision,
      operationId,
      ...(typeof origin !== 'function' ? { fromTask: origin.fromTask } : {}),
    });
    return 'shown';
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** One outstanding navigation per owner. A replayed snapshot, a changed
 * branch or a late bridge reply must never reopen the document or repeat a receipt. */
export class VoicePluginNavigation {
  private consumed = new Set<string>();
  private current: { key: string; controller: AbortController } | null = null;

  close() {
    this.current?.controller.abort('closed');
    this.current = null;
  }

  follow(
    taskId: string,
    run: TaskRun | null,
    voiceNavigation: AgentBridge['voiceNavigation'],
    origin: Origin,
  ) {
    const open = run?.voiceOpen;
    const voice = run?.voice;
    const send = voiceNavigation;
    if (
      !open ||
      !run?.voiceStep?.plugin ||
      run.invocationId !== open.operationId ||
      run.status !== 'running' ||
      voice?.kind !== 'call' ||
      !send
    )
      return this.close();
    const { operationId } = open;
    const key = JSON.stringify([taskId, run.id, voice.sessionId, voice.turnId, operationId]);
    const step = run.voiceStep;
    const plugin = step.plugin;
    const matches =
      step.commandId === open.commandId &&
      step.revision === open.revision &&
      run.snapshot.input.text === open.text &&
      plugin?.pluginId === open.pluginId &&
      plugin.revision === open.pluginRevision &&
      plugin.dispatch === open.dispatch &&
      plugin.destination === open.destination;
    if (key === this.current?.key && matches) return;
    this.close();
    if (this.consumed.has(operationId)) return;
    this.consumed.add(operationId);
    const controller = new AbortController();
    this.current = { key, controller };
    const { signal } = controller;
    const reply = (state: 'claim' | PresentationState) =>
      send(taskId, run.id, {
        sessionId: voice.sessionId,
        turnId: voice.turnId,
        operationId,
        state,
      });
    const navigate = async () => {
      if (!(await reply('claim')).ok) return;
      let state: PresentationState = 'failed';
      if (matches && !signal.aborted) {
        const aborted = new Promise<'closed'>((resolve) => {
          signal.addEventListener('abort', () => resolve('closed'), { once: true });
        });
        state = await Promise.race([present(taskId, open, signal, origin), aborted]).catch(
          () => 'failed' as const,
        );
      }
      if (signal.aborted) state = signal.reason === 'failed' ? 'failed' : 'closed';
      await reply(state);
    };
    const timeout = setTimeout(() => controller.abort('failed'), 38000);
    void navigate()
      .catch(() => {
        if (!signal.aborted) showErrorToast(i18n.t('plugins:surface.notOpenable'));
      })
      .finally(() => {
        clearTimeout(timeout);
        if (this.current?.key === key) this.current = null;
      });
  }
}
