import type { TelemetryPanelEntry } from '@atd/agent-contracts';
import type { AgentRequest } from '../client/agent/bridge';
import type {
  AutomationSessionTarget,
  ExtensionSessionKind,
} from '../client/agent/session-handoff';
import type { SettingsItemLink } from '../client/settings-contract';

/**
 * Messages between the shell's panel, settings and welcome guide windows. The shell's web views share the
 * `ai-app://renderer` origin, so they travel on a `BroadcastChannel` without a round trip through
 * Swift.
 */
export type WindowMessage =
  /** Settings → panel: open the command editor session (`null` creates a command). */
  | { type: 'commandSession'; commandId: string | null }
  /** Settings → panel: open the automation editor session (`null` creates an automation). */
  | { type: 'automationSession'; automation: AutomationSessionTarget }
  /**
   * Settings → panel: prepare and run a command from the settings list, including any
   * screenshot input, before showing the launched command.
   */
  | { type: 'launchCommand'; request: Extract<AgentRequest, { action: 'launch' }> }
  /** Settings → panel: start a create-with-AI session, or an edit session when `target` is set. */
  | { type: 'extensionSession'; kind: ExtensionSessionKind; target: string | null }
  /** Panel → settings: show one command's editor in an already open settings window. */
  | { type: 'openCommand'; commandId: string }
  /** Any window → settings: show one section (a settings section id) in an open settings window. */
  | { type: 'openSection'; section: string }
  /** Any window → settings: show one saved item's page in an open settings window. */
  | { type: 'openItem'; item: SettingsItemLink }
  /** Settings → panel: start Create app on the new draft. */
  | { type: 'createApp' }
  /** Settings → panel: show one task, as Continue editing an app does. */
  | { type: 'openTask'; taskId: string }
  /** Any window → settings: show one user app's page in an open settings window's Apps section. */
  | { type: 'openApp'; appId: string }
  /** Panel → others: the shell showed or hid the panel (the welcome guide's hotkey try-out). */
  | { type: 'panelVisibility'; visible: boolean }
  /** Another window → panel: attributes the next panel open transition to its entry point. */
  | { type: 'telemetryPanelEntry'; entry: TelemetryPanelEntry }
  /**
   * Panel → settings: what the shell answered for the latest global shortcut set, posted after
   * every push and in reply to `shortcutStateRequest`. Only the panel pushes the set, so it alone
   * learns the answer.
   */
  | {
      type: 'shortcutState';
      panelAvailable: boolean;
      screenshotAvailable: boolean;
      recordAvailable: boolean;
      /** As `AgentSnapshot.shortcutErrors` keys them. */
      errors: Record<string, string>;
    }
  /** Settings → panel: a settings window that just loaded asks for the latest `shortcutState`. */
  | { type: 'shortcutStateRequest' };

export interface WindowMessages {
  post(message: WindowMessage): void;
  listen(listener: (message: WindowMessage) => void): () => void;
}

/** Cross-window messages; a window never receives its own posts. */
export function windowMessages(): WindowMessages {
  const channel = new BroadcastChannel('ai-windows');
  const listeners = new Set<(message: WindowMessage) => void>();
  channel.addEventListener('message', (event: MessageEvent<WindowMessage>) => {
    for (const listener of listeners) listener(event.data);
  });
  return {
    post: (message) => channel.postMessage(message),
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
