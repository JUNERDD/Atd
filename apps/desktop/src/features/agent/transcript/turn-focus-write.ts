import { useSyncExternalStore } from 'react';
import type {
  FocusWriteBridge,
  FocusedWriteRequest,
  WriteOffer,
} from '../../../client/agent/bridge';
import { showToast } from '../../../components/toast-store';
import i18n from '../../../i18n';
import { rendererPlatform } from '../../../window-state';
import { refusalText, typingSettings, type WriteRefusal } from '../command-answer';
import { agentApi } from '../use-agent';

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

export function windowsWriteWarning(reason: WriteRefusal, app: string): string | null {
  if (rendererPlatform() !== 'win32') return null;
  switch (reason) {
    case 'interrupted':
    case 'targetChanged':
    case 'targetGone':
    case 'failed':
      return i18n.t(`tasks:commandOutput.windowsWriteUnconfirmed.${reason}`, { app });
    case 'notTrusted':
    case 'noSelection':
    case 'secureInput':
    case 'unsupportedSelection':
      return null;
  }
}

/**
 * Writes `answer` through `bridge` where the person's focus is now, in `app`
 * (`text.writeFocused`, which captures that field afresh): the shell hides the panel and confirms
 * the write by showing it, so success says nothing more. Refusals can fall back to the
 * clipboard. When Windows reports a changed field or unconfirmed write, keep the clipboard
 * intact and ask the user to check the field.
 */
export async function writeAtFocus(
  bridge: FocusWriteBridge,
  answer: string,
  mode: FocusedWriteRequest['mode'],
  app: string,
): Promise<void> {
  let reason: WriteRefusal;
  try {
    const result = await bridge.write({ mode, text: answer, ...(await typingSettings()) });
    if (result.ok) return;
    reason = result.reason;
  } catch (error) {
    console.error('The native shell did not write the answer:', error);
    reason = 'failed';
  }
  const warning = windowsWriteWarning(reason, app);
  if (!warning) await agentApi().copy(answer);
  showToast({ kind: 'warning', text: warning ?? refusalText(reason, app) });
}
