import {
  samePageSelection,
  selectedPage,
  type PageSelection,
  type SelectedPage,
} from '../messages/page-selection.ts';

export interface VisibleTabCheck {
  tabId: number;
  url: string;
  windowId?: number | undefined;
  /** Optional liveness guard checked before and after each async Chrome read. */
  stillValid?: (() => boolean) | undefined;
}

export interface VisibleTabMatch {
  tab: chrome.tabs.Tab;
  windowId: number;
}

export interface VisibleSelectedTabCheck extends VisibleTabCheck {
  /** Expected document nonce and URL to verify via `selectedPage`. */
  selection?: PageSelection | undefined;
  /** Browser document id used to route `selectedPage` to the exact top-level document. */
  documentId?: string | undefined;
  /** Optional async document-authority predicate run inside the visibility verification. */
  verifyDocument?: (() => Promise<boolean>) | undefined;
}

export interface VisibleSelectedTabMatch extends VisibleTabMatch {
  page?: SelectedPage | undefined;
}

async function readVisibleTab(check: VisibleTabCheck): Promise<VisibleTabMatch | undefined> {
  if (check.stillValid?.() === false) return undefined;
  const tab = await chrome.tabs.get(check.tabId).catch(() => undefined);
  if (
    tab === undefined ||
    (tab.id !== undefined && tab.id !== check.tabId) ||
    !tab.active ||
    tab.url !== check.url ||
    tab.pendingUrl !== undefined ||
    (check.windowId !== undefined && tab.windowId !== check.windowId)
  ) {
    return undefined;
  }
  const win = await chrome.windows.get(tab.windowId).catch(() => undefined);
  if (win?.focused !== true || check.stillValid?.() === false) return undefined;
  return { tab, windowId: tab.windowId };
}

/**
 * Verifies that `tabId` is the active, non-navigating tab showing `url` in a focused Chrome
 * window, and—when `selection` or `verifyDocument` is provided—that the top-level document still
 * matches and visibility still holds after the document round trip.
 *
 * Fail-closed: any rejected Chrome read, missing or mismatched tab/window, pending navigation,
 * lost focus, stale document, or failed `stillValid` check returns `undefined`.
 */
export async function verifyVisibleSelectedTab(
  check: VisibleSelectedTabCheck,
): Promise<VisibleSelectedTabMatch | undefined> {
  const before = await readVisibleTab(check);
  if (before === undefined) return undefined;

  if (check.selection === undefined && check.verifyDocument === undefined) return before;

  let page: SelectedPage | undefined;
  if (check.selection !== undefined) {
    page = await selectedPage(check.tabId, check.documentId);
    if (
      page === undefined ||
      page.visible !== true ||
      !samePageSelection(page, check.selection) ||
      check.stillValid?.() === false
    ) {
      return undefined;
    }
  }

  if (check.verifyDocument !== undefined) {
    const ok = await check.verifyDocument().catch(() => false);
    if (!ok || check.stillValid?.() === false) return undefined;
  }

  // Re-read tab and window after the document round trip so an intervening tab switch, window
  // move, navigation, or focus loss cannot inherit the pre-round-trip snapshot.
  const after = await readVisibleTab({
    tabId: check.tabId,
    url: check.url,
    windowId: check.windowId ?? before.windowId,
    stillValid: check.stillValid,
  });
  if (after === undefined) return undefined;
  return page === undefined ? after : { ...after, page };
}
