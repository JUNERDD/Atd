import type { ComputerChromeState } from '../../client/computer-contract';
import type { PanelModalContext, PanelModalRule } from './panel-modal-rules';

/**
 * Atd for Chrome as the shell last reported it (`computer.state` `chrome`). Every rule below reads
 * a missing report (before the shell's first one, or outside the app) as not holding.
 */
function chromeOf({ env }: PanelModalContext): ComputerChromeState | null {
  return env.computer?.chrome ?? null;
}

/**
 * Atd for Chrome can be set up now and has not been: browsers can reach this app (its host
 * manifest is installed), the shell keeps the extension folder for Load unpacked, and no browser
 * profile is paired yet.
 */
export function whenChromeReadyToPair(): PanelModalRule {
  return (ctx) => {
    const chrome = chromeOf(ctx);
    return (
      chrome !== null &&
      chrome.hostManifest === 'installed' &&
      chrome.extensionFolder.status === 'installed' &&
      chrome.connections.length === 0
    );
  };
}

/** The shell keeps the extension folder, so the setup steps can name it and show it in Finder. */
export function whenChromeFolderInstalled(): PanelModalRule {
  return (ctx) => chromeOf(ctx)?.extensionFolder.status === 'installed';
}

/** At least one browser profile is paired with Atd for Chrome. */
export function whenChromePaired(): PanelModalRule {
  return (ctx) => (chromeOf(ctx)?.connections.length ?? 0) > 0;
}
