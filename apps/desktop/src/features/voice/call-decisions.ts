import { answerRequest } from '../../client/agent/bridge-client';
import type { PermissionRequest } from '../../client/agent/permission-schema';
import type { VoiceBridge, VoiceEvent } from '../../client/voice-contract';
import i18n from '../../i18n';
import type { VoiceContext } from './spoken-turn';
import { showErrorToast } from '../../components/toast-store';
import { agentApi } from '../agent/use-agent';
import { showPanel } from '../agent/use-panel-window';

type ActionEvent = Extract<VoiceEvent, { kind: 'action' }>;

export class CallDecisions {
  /** A successful decision can reach the service before the card is removed. */
  private readonly submitted = new Set<string>();

  constructor(private readonly bridge: VoiceBridge) {}

  /** Speech can answer a question. A draft or approval always needs a click. */
  async answer(request: PermissionRequest, text: string, context: VoiceContext) {
    if (request.kind !== 'input' || request.voiceDraft || context.context || context.files?.length)
      throw new Error(i18n.t('voice:call.pending'));
    await answerRequest(agentApi(), request, { answer: text });
  }

  /** Only an explicit native decision can resolve this exact, still-visible approval. */
  async act(event: ActionEvent, current: () => PermissionRequest | null, expand: () => void) {
    const matches = () => {
      const req = current();
      return req?.kind === 'confirmation' &&
        event.taskId === req.taskId &&
        event.runId === req.runId &&
        event.requestId === req.id &&
        event.revision === req.revision
        ? req
        : null;
    };
    const req = matches();
    if (!req || (event.action !== 'approve' && event.action !== 'deny')) return;
    const key = JSON.stringify([req.taskId, req.runId, req.id, req.revision]);
    if (this.submitted.has(key)) return;
    this.submitted.add(key);
    try {
      await answerRequest(agentApi(), req, {
        decision: event.action === 'approve' ? 'once' : 'declined',
      });
    } catch (error) {
      this.submitted.delete(key);
      if (matches()) {
        this.bridge.call({
          kind: 'retryDecision',
          sessionId: event.sessionId,
          turnId: event.turnId,
          taskId: req.taskId,
          runId: req.runId,
          requestId: req.id,
          revision: req.revision,
        });
        showErrorToast(error);
        void showPanel().then(() => {
          if (matches()) expand();
        });
      }
    }
  }
}
