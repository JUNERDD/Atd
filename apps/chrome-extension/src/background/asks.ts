import type { OwnInput, PickedElement } from '../channel/payloads.ts';
import { samePageSelection, selectedPage, type PageSelection } from '../messages/page-selection.ts';
import { MAX_REQUEST_TEXT } from '../messages/request-limit.ts';
import { extensionPlatform } from '../platform.ts';
import { canReply, type AskFailure } from '../messages/views.ts';
import { clipText, type SendFrame } from './native.ts';
import { failure, type AskAnswer, type PendingRequests } from './requests.ts';
import type { Store } from './store.ts';
import { webOrigin } from './urls.ts';

export interface AskDeps {
  store: Store;
  /** `send` for frames that need Atd: dropped while the channel is not ready. */
  forward: SendFrame;
  requests: PendingRequests;
  selectionWitness?: () => () => boolean;
}

/**
 * A request the person sent to Atd. `tab`: a tab's in-page ask, whose page is the tab's own
 * document, with the elements the person picked on it (`elements`). `panel`: the panel's composer,
 * sent from the tab its window shows; its page goes along only while that tab still shows a
 * website, the only page the panel offers to include. `taskId`: the conversation it replies to.
 */
export interface Ask {
  from: 'tab' | 'panel';
  requestId: string;
  tabId: number;
  text: string;
  includePage: boolean;
  pageSelection?: PageSelection;
  taskId?: string;
  elements?: readonly PickedElement[];
  ownInput?: OwnInput;
  /** The top document from Chrome's Port or the tab's prepared content script. */
  documentId?: string;
  currentPort?: () => boolean;
  continueDisplay?: (taskId: string, runId: string) => Promise<void>;
}

/**
 * Sends `ask` to Atd, with the tab's page unless the person left it out, and the elements picked
 * on it only together with it; Atd's answer (or the background's refusal) reaches `answer` by
 * request id. The tab's URL and title are read here, at the moment it is sent, never taken from
 * the surface. The person's input on Atd's own UI goes along only while they could have made it
 * there: the tab's window is focused (and, for an in-page ask, the tab is its active one).
 */
export async function sendAsk(deps: AskDeps, ask: Ask, answer: AskAnswer): Promise<void> {
  const refuse = (reason: AskFailure): void => answer(failure(ask.requestId, reason));
  const windows = extensionPlatform.os === 'windows';
  if (windows && ask.text.length > MAX_REQUEST_TEXT) return refuse('tooLong');
  const early = refusal(deps.store);
  if (early !== undefined) return refuse(early);
  // A reply goes only to a conversation whose latest turn the surfaces show as ended.
  if (ask.taskId !== undefined && !mayReply(deps.store, ask.taskId)) return refuse('failed');
  const authorization = deps.store.state.authorizationGeneration;
  const selected = windows && ask.includePage;
  const sameSelection = selected ? deps.selectionWitness?.() : undefined;
  const expected = ask.pageSelection;
  if (selected && (expected === undefined || ask.documentId === undefined))
    return refuse('pageChanged');
  const tab = await chrome.tabs.get(ask.tabId).catch(() => undefined);
  if (tab === undefined && ask.from === 'panel') return refuse('failed');
  const page = selected ? await selectedPage(ask.tabId, ask.documentId) : undefined;
  const inFront = ask.from === 'panel' || tab?.active === true;
  const win =
    (selected || (ask.ownInput !== undefined && inFront)) && tab?.windowId !== undefined
      ? await chrome.windows.get(tab.windowId).catch(() => undefined)
      : undefined;
  // These reads follow the document round trip so an intervening focus change cannot use
  // the initial tab snapshot. The current content port is also checked before publishing.
  const current = selected ? await chrome.tabs.get(ask.tabId).catch(() => undefined) : tab;
  if (
    selected &&
    (expected === undefined ||
      !samePageSelection(page, expected) ||
      page?.visible !== true ||
      current?.url !== expected.url ||
      current.pendingUrl !== undefined ||
      !current.active ||
      current.windowId !== tab?.windowId ||
      win?.focused !== true)
  )
    return refuse('pageChanged');
  const late = refusal(deps.store);
  if (late !== undefined) return refuse(late);
  if (windows && deps.store.state.authorizationGeneration !== authorization)
    return refuse('failed');
  if (windows && (ask.currentPort?.() === false || sameSelection?.() === false))
    return refuse('pageChanged');
  const withPage =
    ask.includePage && (ask.from === 'tab' || webOrigin(tab?.url ?? '') !== undefined);
  // Without its page, Atd gets neither the tab's URL nor its title.
  const url = withPage ? (page?.url ?? clipText(tab?.url)) : '';
  // Elements are part of the page: without it they are dropped, and an empty list is left out.
  const elements = url !== '' && ask.elements !== undefined ? [...ask.elements] : [];
  if (
    !deps.requests.remember(ask.requestId, {
      tabId: ask.tabId,
      withPage,
      ...(selected && expected !== undefined ? { pageSelection: expected } : {}),
      ...(selected && ask.documentId !== undefined && tab?.windowId !== undefined
        ? { pageDocument: { id: ask.documentId, windowId: tab.windowId } }
        : {}),
      ...(!withPage && ask.continueDisplay !== undefined
        ? { continueDisplay: ask.continueDisplay }
        : {}),
      answer,
    })
  )
    return refuse('failed');
  const sent = deps.forward({
    t: 'ask',
    requestId: ask.requestId,
    // K2 requires a number. A text-only Windows request has no selected browser tab.
    tabId: windows && !withPage ? 0 : ask.tabId,
    url,
    title: withPage ? clipText(page?.title ?? tab?.title) : '',
    text: ask.text,
    ...(ask.taskId === undefined ? {} : { taskId: ask.taskId }),
    ...(elements.length > 0 ? { elements } : {}),
    ...((!windows || withPage) && win?.focused === true && ask.ownInput !== undefined
      ? { ownInput: ask.ownInput }
      : {}),
  });
  if (!sent) deps.requests.fail(ask.requestId, 'notConnected');
}

/** The shell lists runs live first, newest first: a task's first run there is its latest turn. */
function mayReply(store: Store, taskId: string): boolean {
  const latest = store.state.runs.find((run) => run.taskId === taskId);
  return latest !== undefined && canReply(latest);
}

function refusal(store: Store): AskFailure | undefined {
  if (store.state.connection !== 'ready') return 'notConnected';
  if (store.state.pairing.state !== 'paired') return 'notPaired';
  return undefined;
}
