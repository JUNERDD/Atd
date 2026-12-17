import { PluginCommandApprovalSchema, PluginTransferApprovalSchema } from '@atd/agent-contracts';
import { Value } from 'typebox/value';
import type { ConfirmationRequest } from '../../../client/agent/permission-schema';
import type { TaskRun } from '../../../client/agent/task-schema';
import i18n from '../../../i18n';

/** The Island and task show the same destination and full input. If the server adds
 * fields, keep the entire original detail until we know how to label them. */
export function approvalContent(request: ConfirmationRequest): { detail: string; note?: string } {
  const { detail, voiceApproval } = request;
  if (request.scope.tool !== 'command' || !voiceApproval || voiceApproval === 'action')
    return { detail };
  let fields: unknown;
  try {
    fields = JSON.parse(detail);
  } catch {
    return { detail };
  }
  const t = i18n.getFixedT(null, 'voice', 'approvalDetails');
  const lines: string[] = [];
  let note: string | undefined;
  if (voiceApproval === 'pluginTransfer' && Value.Check(PluginTransferApprovalSchema, fields)) {
    note = i18n.t('voice:call.modelForward');
    lines.push(
      t('source', { value: fields.source }),
      t('model', { model: fields.model, provider: fields.provider }),
    );
    if (fields.host) lines.push(t('host', { value: fields.host }));
    if (fields.files.length) lines.push(t('files', { value: JSON.stringify(fields.files) }));
  } else if (
    voiceApproval === 'pluginCommand' &&
    Value.Check(PluginCommandApprovalSchema, fields)
  ) {
    if (fields.forwardsTo)
      note = i18n.t('voice:call.pluginForward', { command: fields.forwardsTo });
    else if (fields.dispatch === 'runtime') note = i18n.t('voice:call.pluginKeep');
    lines.push(t(fields.dispatch, { value: fields.destination }));
    if (Object.keys(fields.arguments).length)
      lines.push(t('args', { value: JSON.stringify(fields.arguments) }));
  } else return { detail };
  lines.unshift(
    t('step', { step: fields.step, command: fields.command }),
    t('plugin', { value: fields.plugin }),
  );
  lines.push(t('revision', { value: fields.revision }));
  if (fields.text) lines.push('', t('input'), fields.text);
  return { detail: lines.join('\n'), ...(note && { note }) };
}

export function haltStatus(run: TaskRun) {
  const halt = run.voiceStep?.halt ?? run.voiceContinuation?.halt;
  if (!halt) return;
  if (halt !== 'declined' && (run.voiceStep?.continueWithAgent || run.voiceContinuation))
    return i18n.t(`voice:continuation.${halt}`);
  return i18n.t(`voice:call.${halt}`);
}

/** A window appearing or a handler returning is never evidence of an external write.
 * Plugin text can appear on a result card, but only local status copy reaches speech. */
export function pluginStatus(run: TaskRun) {
  const step = run.voiceStep;
  if (!step?.plugin || run.status !== 'completed') return;
  if (step.receipt === 'shown') return i18n.t('voice:call.pluginShown');
  if (step.receipt === 'returned') return i18n.t('voice:call.pluginReturned');
  if (step.receipt === 'text') return i18n.t('voice:call.pluginText');
  return step.plugin.dispatch === 'prompt'
    ? i18n.t('voice:call.done')
    : i18n.t('voice:call.pluginUnconfirmed');
}

export function commandReceipt(run: TaskRun | undefined) {
  if (run?.voiceContinuation) return haltStatus(run);
  if (!run?.voiceStep) return;
  const { receipt } = run.voiceStep;
  const status = receipt === 'returned' || receipt === 'shown' ? pluginStatus(run) : undefined;
  return [status, haltStatus(run)].filter(Boolean).join(' ');
}
