import type { ExtensionFrameBody } from '../channel/protocol.ts';
import type { SelectedPage } from '../messages/page-selection.ts';
import { clipText } from './native.ts';
import type { OwnedTab } from './owned-tabs.ts';

export async function readOwnedTabState(
  tabId: number,
  entry: OwnedTab,
  checkedPage?: () => Promise<SelectedPage | undefined>,
): Promise<ExtensionFrameBody<'tab.state'> | undefined> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab === undefined) return;
  const window = await chrome.windows.get(tab.windowId).catch(() => undefined);
  const page = await checkedPage?.();
  // A Windows report takes its metadata only from the exact document the user selected.
  if (checkedPage !== undefined && (page === undefined || page.url !== tab.url)) return;
  return {
    t: 'tab.state',
    tabId,
    runId: entry.runId,
    ...(entry.targetId === undefined ? {} : { targetId: entry.targetId }),
    url: page?.url ?? clipText(tab.url),
    title: clipText(page?.title ?? tab.title),
    active: tab.active,
    focused: tab.active && window?.focused === true,
    ...(entry.lastInputAt === undefined ? {} : { lastInputAt: entry.lastInputAt }),
  };
}
