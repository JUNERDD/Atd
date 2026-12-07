import { useSyncExternalStore } from 'react';
import type {
  FocusWriteBridge,
  FocusedWriteRequest,
  WriteOffer,
} from '../../../client/agent/bridge';
import { showToast } from '../../../components/toast-store';
import {
  copyWriteFallback,
  refusalText,
  typingSettings,
  windowsWriteWarning,
  writeOutcome,
} from '../command-answer';

const noOffer = () => null;
const noSubscription = () => () => undefined;

/** The panel's writes where the person's focus is now, and what that focus offers. */
export interface FocusWrite {
  bridge: FocusWriteBridge;
  offer: WriteOffer;
}

/**
 * Where the person's focus is now, as the shell offers it to the panel's write buttons
 * (`text.writeOffer`): null while it cannot take text, the panel is hidden, or the page has no
 * shell to follow it.
 */
export function useFocusWrite(): FocusWrite | null {
  const bridge = window.desktop?.agent?.focusWrite;
  const offer = useSyncExternalStore(bridge?.onOffer ?? noSubscription, bridge?.offer ?? noOffer);
  return bridge && offer ? { bridge, offer } : null;
}

/**
 * Writes `answer` through `bridge` where the person's focus is now, in `app`
 * (`text.writeFocused`, which captures that field afresh): the shell hides the panel and confirms
 * the write by showing it. On Windows a failed or interrupted write leaves the answer available
 * in the conversation and shows why the write did not finish.
 */
export async function writeAtFocus(
  bridge: FocusWriteBridge,
  answer: string,
  mode: FocusedWriteRequest['mode'],
  app: string,
): Promise<void> {
  const settings = await typingSettings();
  const reason = await writeOutcome(() => bridge.write({ mode, text: answer, ...settings }));
  if (!reason) return;
  await copyWriteFallback(answer);
  showToast({
    kind: 'warning',
    text: windowsWriteWarning(reason, app) ?? refusalText(reason, app),
  });
}
