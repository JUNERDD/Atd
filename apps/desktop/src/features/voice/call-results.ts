import { isPluginDispatchRun, SPOKEN_AGENT_NAME, writesBack } from '@atd/agent-contracts';
import type { PermissionRequest } from '../../client/agent/permission-schema';
import type { TaskRun } from '../../client/agent/task-schema';
import type { VoiceCall } from '../../client/voice-contract';
import { approvalContent, haltStatus } from '../agent/transcript/spoken-command';
import { scopeKey, scopeValues } from '../agent/transcript/permission-copy';
import i18n from '../../i18n';

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type CallPost = DistributeOmit<VoiceCall, 'sessionId' | 'turnId'>;
export type Result = { title: string; body: string; runId: string };

export function promptPost(request: PermissionRequest): CallPost {
  const { taskId, runId, id: requestId, revision } = request;
  const binding = { taskId, runId, requestId, revision };
  if (request.kind === 'input') {
    const draft = request.voiceDraft;
    if (draft)
      return {
        ...binding,
        kind: 'draft',
        title: i18n.t(`voice:draft.${draft.kind}`),
        body: [request.title, draft.target, draft.body, i18n.t('voice:draft.editHint')].join(
          '\n\n',
        ),
      };
    return {
      ...binding,
      kind: 'question',
      brief: i18n.t('voice:call.askForInput'),
      title: i18n.t('voice:call.question'),
      body: [request.title, ...request.options].join('\n'),
    };
  }
  const title = i18n.t(scopeKey(request), { ...scopeValues(request.scope), ns: 'tasks' });
  const { note, detail } = approvalContent(request);
  return {
    ...binding,
    kind: 'approval',
    title: title.slice(0, 512),
    body: [note, request.forcedBy?.pluginName, request.forcedBy?.reason, detail]
      .filter(Boolean)
      .join('\n'),
  };
}

export function pagePost(
  results: Result[],
  page: number,
  options?: { brief?: string; silent?: boolean },
): CallPost {
  const result = results[page];
  if (!result) return { kind: 'ready' };
  const base = { ...result, page, total: results.length };
  if (options?.silent) return { ...base, kind: 'receipt' };
  return { ...base, kind: 'answer', ...(options?.brief ? { brief: options.brief } : {}) };
}

/** A call has no verified text insertion target. Keep the delivery notice out of Markdown and Copy. */
export function callDelivery(run: TaskRun) {
  if (run.voiceStep?.continueWithAgent) return;
  if (isPluginDispatchRun(run)) return;
  const action = run.voiceStep?.output.action;
  if (run.status !== 'completed' || !action || run.voiceIntermediate) return;
  if (writesBack(action) || action === 'annotate') return i18n.t('voice:call.previewOnly');
  if (action === 'copy') return i18n.t('voice:call.readyToCopy');
  return;
}

// A confirmed language is announced by its local display name. Untrusted parameter
// values and suggested text never become a speech template.
export function commandBrief(run: TaskRun) {
  if (run.voiceStep?.continueWithAgent) return;
  const delivery = run.voiceStep?.delivery;
  if (!delivery || run.voiceIntermediate || run.status !== 'completed') return;
  if (delivery.kind !== 'translation') return i18n.t(`voice:call.${delivery.kind}`);
  const code = delivery.language;
  if (code && /^[a-z]{2,3}$/.test(code)) {
    const display = (locale: string) =>
      new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' }).of(code);
    const names = new Map(
      [...new Set(['en', 'zh-CN', i18n.language])].map((locale) => [locale, display(locale)]),
    );
    const label = names.get(i18n.language);
    const confirmed = [code, ...names.values()].map((name) => name?.toLowerCase());
    if (
      label &&
      Object.values(run.snapshot.input.arguments).some(
        (value) => typeof value === 'string' && confirmed.includes(value.trim().toLowerCase()),
      )
    )
      return i18n.t('voice:call.translatedTo', { language: label });
  }
  return i18n.t('voice:call.translation');
}

export function makeResult(run: TaskRun, body: string, incomplete = false): Result {
  const title =
    (run.voiceContinuation && SPOKEN_AGENT_NAME) ||
    run.voiceStep?.name ||
    run.snapshot.command?.name ||
    run.snapshot.input.text.trim().split('\n')[0] ||
    i18n.t('voice:call.answer');
  const failed = run.status !== 'completed' || incomplete;
  // Preserve partial Markdown for reading and copying. Its failure notice
  // belongs to the card, never to the text the person copies.
  const notice = haltStatus(run) || (failed && body ? i18n.t('voice:call.failed') : undefined);
  const delivery = body && !failed && !notice ? callDelivery(run) : undefined;
  return {
    runId: run.id,
    title: [body && notice, title, delivery].filter(Boolean).join(' · ').slice(0, 512),
    body: body || notice || i18n.t(failed ? 'voice:call.failed' : 'voice:call.noText'),
  };
}
