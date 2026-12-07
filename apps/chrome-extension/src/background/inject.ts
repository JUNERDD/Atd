import type { BackgroundDiagReporter } from '../diagnostics/recorder.ts';
import { sanitizeOrigin, summarizeError } from '../diagnostics/sanitize.ts';
import { selectedPage, type PageSelection } from '../messages/page-selection.ts';
import { openPanel } from './action-surface.ts';
import { verifyVisibleSelectedTab } from './selected-tab.ts';
import type { Surfaces } from './surfaces.ts';

/** How long a freshly injected content script gets to say `ready`. */
const READY_TIMEOUT_MS = 1_500;

/**
 * The content script in tabs that lack it: tabs open before the extension loaded or updated, where
 * Chrome does not inject the manifest's content script by itself. The script guards against a
 * second copy in the same document, so injecting where one already runs is harmless.
 */
export class ContentInjector {
  /** Whether the person allowed file URLs, as last read (unknown until the first read returns). */
  private fileAccess: boolean | undefined;
  private readonly surfaces: Surfaces;
  private readonly onDiagnostic: BackgroundDiagReporter | undefined;

  constructor(surfaces: Surfaces, onDiagnostic?: BackgroundDiagReporter) {
    this.surfaces = surfaces;
    this.onDiagnostic = onDiagnostic;
    this.readFileAccess().catch(() => undefined);
  }

  /**
   * Whether the content script can run in `tab` as far as this worker knows now, without awaiting
   * anything (a click's gesture would not survive it): its script said `ready`, or the tab shows a
   * web page Chrome lets extensions script, or a local file once the person allowed file URLs. A
   * worker the click just woke may not have read that setting yet, and counts a file as out of
   * reach until it has.
   */
  reaches(tab: chrome.tabs.Tab): boolean {
    if (tab.id !== undefined && this.surfaces.hasContent(tab.id)) return true;
    return scriptable(tab.url ?? '', this.fileAccess === true);
  }

  /** True once the tab's content script is ready; false where it cannot run. */
  async ensure(tabId: number): Promise<boolean> {
    if (this.surfaces.hasContent(tabId)) return true;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    const file = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0];
    if (tab === undefined || file === undefined) return false;
    if (!scriptable(tab.url ?? '', await this.readFileAccess())) return false;
    const origin = sanitizeOrigin(tab.url);
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
    } catch (error) {
      // Pages Chrome keeps from extensions that a URL does not tell (error pages, blocked hosts).
      console.info(`[atd] could not reach tab ${tabId}`, error);
      this.onDiagnostic?.({
        level: 'warn',
        cat: 'inject',
        code: 'execute_failed',
        tabId,
        ...(origin === undefined ? {} : { origin }),
        msg: summarizeError(error, 'Could not inject content script'),
      });
      return false;
    }
    const ready = await this.surfaces.waitForContent(tabId, READY_TIMEOUT_MS);
    if (!ready) {
      this.onDiagnostic?.({
        level: 'warn',
        cat: 'inject',
        code: 'ready_timeout',
        tabId,
        ...(origin === undefined ? {} : { origin }),
        msg: `Content script did not become ready within ${READY_TIMEOUT_MS}ms`,
      });
    }
    return ready;
  }

  readyDocument(tabId: number): string | undefined {
    return this.surfaces.contentDocumentId(tabId);
  }

  /** Identifies the active, visible top document using only a fixed isolated-world comparison. */
  async activeDocument(
    tabId: number,
    url: string,
    authorized: () => boolean,
  ): Promise<string | undefined> {
    if (!authorized() || !scriptable(url, false)) return;
    try {
      const visible = await verifyVisibleSelectedTab({ tabId, url, stillValid: authorized });
      if (visible === undefined) return;
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        injectImmediately: true,
        func: (expected: string) =>
          document.readyState !== 'loading' &&
          document.visibilityState === 'visible' &&
          location.href === expected,
        args: [url],
      });
      if (authorized() && frame?.frameId === 0 && frame.result === true)
        return frame.documentId || undefined;
    } catch {
      // Chrome can decline scripting on a page that looks like an ordinary website.
      return;
    }
  }

  /** Initializes only the document the user confirmed, even during a same-URL reload. */
  async prepareDocument(
    tabId: number,
    url: string,
    documentId: string,
    authorized: () => boolean,
  ): Promise<PageSelection | undefined> {
    if ((await this.activeDocument(tabId, url, authorized)) !== documentId || !authorized()) return;
    try {
      let page = await selectedPage(tabId, documentId);
      if (page === undefined) {
        const file = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0];
        if (
          file === undefined ||
          (await this.activeDocument(tabId, url, authorized)) !== documentId ||
          !authorized()
        )
          return;
        const [frame] = await chrome.scripting.executeScript({
          target: { tabId, documentIds: [documentId] },
          injectImmediately: true,
          files: [file],
        });
        if (frame?.frameId !== 0 || frame.documentId !== documentId || !authorized()) return;
        page = await selectedPage(tabId, documentId);
      }
      if (
        page?.url === url &&
        (await this.activeDocument(tabId, url, authorized)) === documentId &&
        authorized()
      )
        return { url, document: page.document };
    } catch {
      return;
    }
  }

  private async readFileAccess(): Promise<boolean> {
    this.fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
    return this.fileAccess;
  }
}

/**
 * Web pages other than the Web Store (Chrome keeps every extension off it), and local files once
 * the person allowed file URLs; never browser pages (chrome://, the new tab page), other
 * extensions' pages, or anything else.
 */
function scriptable(url: string, fileAccess: boolean): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'file:') return fileAccess;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const { hostname, pathname } = parsed;
  const store =
    hostname === 'chromewebstore.google.com' ||
    (hostname === 'chrome.google.com' && pathname.startsWith('/webstore'));
  return !store;
}

/**
 * Opens the in-page ask in `tab` (the toolbar button with its `ask` choice, or the ask shortcut
 * ⇧⌘K by default), or closes it where it shows: the tab's content script shows it at the HUD's
 * place in every connection state, saying why when Atd cannot take a request. Where the script
 * turns out not to run after all, Atd's panel opens instead; Chrome may refuse that this long after
 * the person's action, which leaves nothing more to do.
 */
async function openAsk(
  tab: { id: number; windowId: number },
  injector: ContentInjector,
  surfaces: Surfaces,
): Promise<void> {
  if ((await injector.ensure(tab.id)) && surfaces.postToTab(tab.id, { type: 'ask.open' })) return;
  await openPanel({ windowId: tab.windowId });
}

/**
 * The person asked for Atd in `tab` (the toolbar button, the ask shortcut): the in-page ask where
 * the tab's content script can run, in every connection state, else Atd's panel. Decided before
 * anything is awaited, so the panel opens within the person's gesture; the in-page ask waits for
 * the restored state (a click may have woken the worker).
 */
export function askInTab(
  tab: chrome.tabs.Tab,
  injector: ContentInjector,
  surfaces: Surfaces,
  booted: Promise<void>,
): void {
  const tabId = tab.id;
  if (tabId === undefined || !injector.reaches(tab)) {
    void openPanel({ windowId: tab.windowId });
    return;
  }
  void booted.then(() => openAsk({ id: tabId, windowId: tab.windowId }, injector, surfaces));
}

/**
 * The ask shortcut: the in-page ask (or the panel where it cannot run) whatever the person chose
 * for the toolbar button. Chrome names the tab for a shortcut pressed in a browser window; without
 * one, the query costs the gesture and the panel may no longer open.
 */
export async function askFromShortcut(
  tab: chrome.tabs.Tab | undefined,
  injector: ContentInjector,
  surfaces: Surfaces,
  booted: Promise<void>,
): Promise<void> {
  const target =
    tab?.id === undefined
      ? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]
      : tab;
  if (target !== undefined) askInTab(target, injector, surfaces, booted);
}
