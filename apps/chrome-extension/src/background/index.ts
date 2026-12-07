import {
  DiagRecorder,
  installBackgroundErrorCapture,
  type BackgroundDiagReporter,
} from '../diagnostics/recorder.ts';
import { summarizeError } from '../diagnostics/sanitize.ts';
import { detectPlatformPolicy, setPlatformPolicy } from '../platform.ts';
import { actionClicked, configureActionSurface, panelSurface } from './action-surface.ts';
import { Debuggee } from './cdp/debuggee.ts';
import { CdpError } from './cdp/messages.ts';
import { CdpTranslator } from './cdp/translator.ts';
import { ASK_COMMAND, refreshShortcuts } from './commands.ts';
import {
  handleContentIntent,
  handleInvalidContent,
  type ContentIntentDeps,
} from './content-intents.ts';
import { FollowUps } from './follow-ups.ts';
import { HiddenRuns } from './hidden-runs.ts';
import { setLanguage } from './i18n.ts';
import { browserLabel, browserVersion, helloFrame, installationId } from './identity.ts';
import { Indicators } from './indicators.ts';
import { askFromShortcut, askInTab, ContentInjector } from './inject.ts';
import { NativeChannel, type CloseReason, type SendFrame } from './native.ts';
import { handleOptionsIntent, type OptionsIntentDeps } from './options-intents.ts';
import { OwnedTabs } from './owned-tabs.ts';
import { Ownership } from './ownership.ts';
import { Pairing } from './pairing.ts';
import { handlePanelIntent, type PanelIntentDeps } from './panel-intents.ts';
import { PanelPagePreparation } from './panel-page.ts';
import { Pointers } from './pointer.ts';
import { optionsView, panelView, shownRun, tabView, type TabRuns } from './projection.ts';
import { PendingRequests } from './requests.ts';
import { RunLinks } from './run-links.ts';
import { pollBuilds, SelfReload } from './self-reload.ts';
import { restoreSettings } from './settings.ts';
import { handleShellFrame, type ShellFrameDeps } from './shell-frames.ts';
import { effectivePrefs, restorePrefs, Store } from './store.ts';
import { Surfaces } from './surfaces.ts';
import { listenToTabs } from './tab-events.ts';
import { TabGroups } from './tab-group.ts';
import { windowsTabRuns } from './windows-ask-display.ts';
import { WindowsPageAccess } from './windows-page-access.ts';

/**
 * The service worker of Atd for Chrome (an MV3 module). It owns the native channel to the Atd
 * shell and every Chrome API side effect; the content scripts and the panels render the views it
 * pushes and send intents back. Every listener is added in this first turn, because Chrome hands
 * the event that woke a stopped worker only to listeners registered then; work that needs the
 * restored state waits for `booted`. Startup always connects, so a worker stopped while it backed
 * off reconnects on its next wake.
 */

const policy = detectPlatformPolicy();
setPlatformPolicy(policy);

const store = new Store();
/** Where Atd's panel opens (the in-page ask's Open side panel, the options page); fixed. */
const panel = panelSurface();
const send: SendFrame = (frame) => channel.send(frame);
/** Frames that need Atd: dropped while the channel is not ready. */
const forward: SendFrame = (frame) => store.state.connection === 'ready' && channel.send(frame);
/**
 * Frames the shell handles itself (opening Atd or its settings): they also go through while the
 * shell answers without its service.
 */
const toShell: SendFrame = (frame) =>
  (store.state.connection === 'ready' || store.state.connection === 'serviceUnavailable') &&
  channel.send(frame);

const diagnostics = new DiagRecorder(send);
installBackgroundErrorCapture(diagnostics);
const onDiag: BackgroundDiagReporter = (input) => diagnostics.recordBackground(input);

const pairing = new Pairing(store, send, onDiag);
const owned = new OwnedTabs();
const groups = new TabGroups();
const links = new RunLinks(() => surfaces.schedulePush(), policy);
const hidden = new HiddenRuns(() => surfaces.schedulePush());
const surfaces = new Surfaces(
  {
    panel: () =>
      panelView(
        store.state,
        browserLabel(),
        policy.explicitPageAttachment ? store.pageAuthorization() : undefined,
        policy,
      ),
    options: () => optionsView(store.state, browserLabel(), panel),
    tab: (tabId, url) => tabView(store.state, tabId, url, tabRuns(tabId), panel, policy),
    windowsTab: async (tabId, url, id) => {
      const runs = await windowsTabRuns(windowsAccess.display, hidden, tabId, url, id);
      return tabView(store.state, tabId, url, runs, panel, policy);
    },
  },
  {
    content: (tabId, intent, reply, origin, id) =>
      handleContentIntent(contentDeps, tabId, intent, reply, origin, id),
    invalidContent: (tabId, message) => handleInvalidContent(contentDeps, tabId, message),
    lostDocument: (tabId) => windowsAccess.withdraw(tabId),
    panel: (intent, reply) => handlePanelIntent(panelDeps, intent, reply),
    options: (intent, tab) => handleOptionsIntent(optionsDeps, intent, tab),
    pageOpened: () => void refreshShortcuts(store),
    onDiagnostic: onDiag,
  },
  policy,
);
const injector = new ContentInjector(surfaces, onDiag);
const selfReload = new SelfReload({
  contentTabs: () => surfaces.contentTabs(),
  inject: (tabId) => injector.ensure(tabId),
  outdated: (outdated) => {
    if (outdated !== store.state.outdated) store.update({ outdated });
  },
  beforeReload: () => diagnostics.prepareReload(),
  onDiagnostic: onDiag,
});
const pointers = new Pointers(owned, surfaces);
const ownership = new Ownership({
  owned,
  groups,
  injector,
  pointers,
  send,
  policy,
  onDiagnostic: onDiag,
  currentPage: (selection) => windowsAccess.current(selection),
});
const requests = new PendingRequests();
const followUps = new FollowUps((taskId) => {
  for (const tabId of surfaces.contentTabs())
    if (shownRun(store.state, tabId, tabRuns(tabId), policy)?.taskId === taskId)
      surfaces.postToTab(tabId, { type: 'followUp.failed', taskId });
});
const indicators = new Indicators(store, owned, groups);
const debuggee = new Debuggee({
  event: (tabId, child, method, params) => translator.debuggerEvent(tabId, child, method, params),
  input: (tabId) => owned.noteAtdInput(tabId),
});
const translator = new CdpTranslator({
  send,
  debuggee,
  visibleTabs: () => owned.activeTabs(),
  openTab: openForWorker,
  closeTab: (tabId) => chrome.tabs.remove(tabId),
  version: browserVersion,
  onDiagnostic: onDiag,
});
const windowsAccess = new WindowsPageAccess({
  store,
  links,
  requests,
  owned,
  ownership,
  translator,
  displayChanged: () => surfaces.schedulePush(),
});
const channel = new NativeChannel({
  hello: () =>
    selfReload.build().then((build) => helloFrame(pairing.currentSecret(), build, policy)),
  frame: (frame) => handleShellFrame(frameDeps, frame),
  closed: channelClosed,
  policy,
  onDiagnostic: onDiag,
});

const contentDeps: ContentIntentDeps = {
  store,
  forward,
  toShell,
  surfaces,
  requests,
  ownership,
  followUps,
  hidden,
  diagnostics,
  policy,
  shownRun: (tabId) => shownRun(store.state, tabId, tabRuns(tabId), policy),
  display: windowsAccess.display,
  selectionWitness: () => windowsAccess.display.selectionWitness(),
};
const panelDeps: PanelIntentDeps = {
  store,
  forward,
  toShell,
  reconnect: () => {
    channel.reconnectNow();
    store.update({ connection: 'connecting' });
  },
  pairing,
  owned,
  pages: new PanelPagePreparation(store, injector),
  selectionWitness: () => windowsAccess.display.selectionWitness(),
  requests,
  diagnostics,
  policy,
};
const optionsDeps: OptionsIntentDeps = {
  store,
  forward,
  toShell,
  restored: () => booted,
  diagnostics,
  policy,
};
const frameDeps: ShellFrameDeps = {
  store,
  channel,
  pairing,
  ownership,
  pointers,
  translator,
  requests,
  links,
  hidden,
  followUps,
  diagnostics,
  selfReload,
  windowsAccess,
  policy,
};

store.subscribe(() => {
  setLanguage(effectivePrefs(store.state.prefs).language);
  surfaces.schedulePush();
  indicators.schedule();
});
owned.onChange(() => {
  translator.visibilityChanged();
  surfaces.schedulePush();
  indicators.schedule();
});

configureActionSurface();
const booted = boot();
void selfReload.restoreTabs(booted);
// A literal mode, so the release build leaves the polling out entirely.
if (import.meta.env.MODE === 'dev') pollBuilds(selfReload);

chrome.runtime.onConnect.addListener((port) => surfaces.accept(port));
chrome.action.onClicked.addListener((tab) =>
  actionClicked(tab, store.state.settings.toolbarAction, (target) =>
    askInTab(target, injector, surfaces, booted),
  ),
);
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === ASK_COMMAND) void askFromShortcut(tab, injector, surfaces, booted);
});
chrome.debugger.onEvent.addListener((source, method, params) =>
  debuggee.handleEvent(source, method, params),
);
chrome.debugger.onDetach.addListener((source, reason) => {
  const tabId = source.tabId;
  if (tabId === undefined || !debuggee.forget(tabId)) return;
  translator.debuggerDetached(tabId);
  void booted.then(() =>
    ownership.debuggerDetached(tabId, reason, () => translator.visibilityChanged()),
  );
});
listenToTabs({
  ownership,
  owned,
  groups,
  surfaces,
  translator,
  links,
  hidden,
  diagnostics,
  windowsAccess,
  policy,
  booted,
});

/**
 * What this worker knows of a tab's runs: the run owning it, those asked from it without its page,
 * and the ended ones whose HUD left it.
 */
function tabRuns(tabId: number): TabRuns {
  const entry = owned.get(tabId);
  const selectedOnly = policy.selectedCaptureOnly;
  const linked = selectedOnly ? [] : links.displayRuns(tabId);
  if (entry !== undefined && (!selectedOnly || entry.selection !== undefined))
    linked.unshift(entry.runId);
  return { linked, hidden: hidden.inTab(tabId), localOnly: selectedOnly };
}

/**
 * Restores what the last worker lifetime kept, then connects (also when restoring failed). The
 * installation id comes first: replacing an invalid one forgets the stored pairing.
 */
async function boot(): Promise<void> {
  try {
    await diagnostics.restore();
    await installationId(onDiag);
    const [prefs] = await Promise.all([
      restorePrefs(onDiag),
      restoreSettings(store, onDiag),
      pairing.restore(),
      owned.restore(onDiag),
      groups.restore(onDiag),
      links.restore(onDiag),
      hidden.restore(onDiag),
      debuggee.restore(onDiag),
    ]);
    if (policy.selectedCaptureOnly) {
      windowsAccess.revokeAll();
      await translator.restoreCaptureReceipts();
    }
    if (prefs !== undefined) store.update({ prefs });
    surfaces.schedulePush();
    await refreshShortcuts(store);
  } catch (error) {
    console.warn('[atd] could not restore the last state', error);
    onDiag({
      level: 'error',
      cat: 'boot',
      code: 'restore_failed',
      msg: summarizeError(error, 'Could not restore service worker state'),
    });
  }
  if (policy.selectedCaptureOnly) windowsAccess.observeRevocation();
  channel.connect();
}

function channelClosed(reason: CloseReason): void {
  diagnostics.setPaired(false);
  store.update({ connection: reason });
  pairing.onDisconnected();
  translator.closeAll();
  requests.failAll('notConnected');
  followUps.clear();
  pointers.clearAll();
}

/** `Target.createTarget` from the worker: a background tab for the run that took a tab last. */
async function openForWorker(url: string): Promise<number> {
  const runId = owned.latestActiveRun();
  if (runId === undefined) throw new CdpError('No Atd run is using this browser.');
  return ownership.openForRun(runId, url);
}
