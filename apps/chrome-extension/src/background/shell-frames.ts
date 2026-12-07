import {
  CHANNEL_REJECTION_CODES,
  type ChannelRejectionCode,
  type ShellFrame,
  type ShellFrameOf,
} from '../channel/protocol.ts';
import { getPlatformPolicy, type PlatformPolicy } from '../platform.ts';
import type { DiagRecorder } from '../diagnostics/recorder.ts';
import type { AskFailure } from '../messages/views.ts';
import type { CdpTranslator } from './cdp/translator.ts';
import type { FollowUps } from './follow-ups.ts';
import type { HiddenRuns } from './hidden-runs.ts';
import type { NativeChannel } from './native.ts';
import type { Ownership } from './ownership.ts';
import type { Pairing } from './pairing.ts';
import type { Pointers } from './pointer.ts';
import type { PendingRequests } from './requests.ts';
import type { RunLinks } from './run-links.ts';
import type { SelfReload } from './self-reload.ts';
import { persistPrefs, type Store } from './store.ts';
import type { WindowsPageAccess } from './windows-page-access.ts';

export interface ShellFrameDeps {
  store: Store;
  channel: NativeChannel;
  pairing: Pairing;
  ownership: Ownership;
  pointers: Pointers;
  translator: CdpTranslator;
  requests: PendingRequests;
  links: RunLinks;
  hidden: HiddenRuns;
  followUps: FollowUps;
  diagnostics: DiagRecorder;
  selfReload: SelfReload;
  windowsAccess: WindowsPageAccess;
  policy?: PlatformPolicy;
}

/** Routes one validated shell frame (K2) to the module that owns its concern. */
export function handleShellFrame(deps: ShellFrameDeps, frame: ShellFrame): void {
  const policy = deps.policy ?? getPlatformPolicy();
  switch (frame.t) {
    case 'welcome':
      welcome(deps, frame, policy);
      return;
    case 'pair.state':
      deps.pairing.onState(frame);
      if (frame.state === 'paired' && frame.secret !== undefined) deps.diagnostics.setPaired(true);
      return;
    case 'unpaired':
      deps.pairing.onUnpaired();
      deps.diagnostics.setPaired(false);
      return;
    case 'prefs': {
      const prefs = { language: frame.language, glowEffects: frame.glowEffects };
      deps.store.update({ prefs });
      persistPrefs(prefs);
      return;
    }
    case 'sites':
      if (policy.sitesEnabled) deps.store.update({ sites: frame.origins });
      return;
    case 'runs':
      if (policy.selectedCaptureOnly) deps.windowsAccess.display.apply(frame.runs);
      deps.store.update({ runs: frame.runs });
      deps.links.applyRuns(frame.runs);
      deps.hidden.applyRuns(frame.runs);
      void deps.ownership.applyRuns(frame.runs);
      return;
    case 'pointer':
      deps.pointers.apply(frame);
      return;
    case 'tab.hand':
      if (policy.selectedCaptureOnly) {
        const selection = deps.links.selected(frame.runId, frame.tabId);
        if (selection !== undefined) void deps.ownership.hand(frame.runId, frame.tabId, selection);
        return;
      }
      if (handAllowed(deps, frame.runId, frame.tabId))
        void deps.ownership.hand(frame.runId, frame.tabId);
      else {
        console.warn(
          `[atd] refused to hand tab ${frame.tabId}: no ask of this tab started the run`,
        );
        deps.diagnostics.recordBackground({
          level: 'warn',
          cat: 'ownership',
          code: 'tab_hand_refused',
          runId: frame.runId,
          tabId: frame.tabId,
          msg: 'Refused tab.hand: no ask of this tab started the run',
        });
      }
      return;
    case 'tab.open':
      if (!policy.fullTabOwnership) {
        deps.channel.send({
          t: 'tab.openFailed',
          requestId: frame.requestId,
          reason: 'Windows Chrome access uses only the tab selected from the extension.',
        });
        return;
      }
      void deps.ownership.open(frame.requestId, frame.runId, frame.url);
      return;
    case 'cdp.open':
      if (frame.selection === undefined) {
        if (policy.fullTabOwnership) deps.translator.open(frame.conn);
      } else if (policy.selectedCaptureOnly) {
        const authority = deps.windowsAccess.capture(frame.selection);
        if (authority === undefined)
          deps.translator.refuseCapture(frame.conn, frame.selection.proof);
        else deps.translator.openSelected(frame.conn, frame.selection, authority);
      }
      return;
    case 'cdp.close':
      deps.translator.close(frame.conn);
      return;
    case 'cdp':
      deps.translator.message(frame.conn, frame.msg);
      return;
    case 'ask.accepted': {
      if (policy.selectedCaptureOnly) {
        deps.windowsAccess.accepted(frame);
        return;
      }
      const { requestId, taskId, runId } = frame;
      const ask = deps.requests.deliver({
        type: 'ask.status',
        requestId,
        state: 'accepted',
        taskId,
        runId,
      });
      if (ask !== undefined) deps.links.accepted(runId, ask.tabId, ask.withPage);
      return;
    }
    case 'ask.failed':
      deps.requests.fail(frame.requestId, askFailure(frame.reason));
      return;
    case 'error': {
      // An error about a request or a follow-up fails it in its tab; an unreferenced channel
      // rejection halts reconnects so the panel can explain why; any other is only logged.
      const { ref } = frame;
      if (ref !== undefined && (deps.requests.fail(ref, 'failed') || deps.followUps.refused(ref)))
        return;
      console.warn(`[atd] Atd reported "${frame.code}"`, frame.message);
      const rejection = ref === undefined ? channelRejection(frame.code) : undefined;
      if (rejection !== undefined) {
        deps.diagnostics.recordBackground({
          level: 'warn',
          cat: 'native',
          code: rejection,
          msg: frame.message || `Shell rejected channel (${rejection})`,
        });
        deps.channel.halt(rejection === 'originMismatch' ? 'hostMissing' : rejection);
        return;
      }
      // Never record `notPaired` or `malformed` shell errors to guarantee zero feedback loops.
      if (frame.code !== 'notPaired' && frame.code !== 'malformed' && ref !== 'diag.batch') {
        deps.diagnostics.recordBackground({
          level: 'warn',
          cat: 'native',
          code: frame.code,
          msg: frame.message || `Shell reported error "${frame.code}"`,
        });
      }
      return;
    }
  }
}

/**
 * `welcome`: the shell's answer to `hello`, sent again whenever one of its members changes. The
 * channel is usable once `hostState` is `ready`; `extensionBuild` may bring a reload onto new files
 * or show that this extension runs from another folder than Atd's (`SelfReload.welcomed`).
 */
function welcome(
  deps: ShellFrameDeps,
  frame: ShellFrameOf<'welcome'>,
  policy: PlatformPolicy,
): void {
  deps.channel.resetBackoff();
  if (policy.selectedCaptureOnly) deps.translator.replayCaptureReceipts();
  persistPrefs(frame.prefs);
  const browser = frame.browser?.trim() || undefined;
  deps.store.update({
    connection: frame.hostState,
    browser,
    prefs: frame.prefs,
    sites: policy.sitesEnabled ? frame.sites : [],
  });
  deps.pairing.onWelcome(frame.paired, frame.label);
  deps.diagnostics.setPaired(frame.paired);
  void deps.selfReload.welcomed(frame.extensionBuild);
}

/**
 * `tab.hand` is honored only for the tab an ask with its page came from: the ask Atd accepted for
 * this run, or one still waiting for its answer (the run is then tied to the tab here).
 */
function handAllowed(deps: ShellFrameDeps, runId: string, tabId: number): boolean {
  if (deps.links.mayHand(runId, tabId)) return true;
  if (!deps.requests.awaitsAskWithPage(tabId)) return false;
  deps.links.accepted(runId, tabId, true);
  return true;
}

/** The shell's `ask.failed` code as the asking surface knows it; any other reads as `failed`. */
function askFailure(reason: string): AskFailure {
  if (reason === 'tooLong') return 'tooLong';
  return reason === 'otherHost' || reason === 'serviceUnavailable' ? reason : 'failed';
}

/** Whether an unreferenced `error` frame carries a canonical shell rejection code. */
function channelRejection(code: string): ChannelRejectionCode | undefined {
  return CHANNEL_REJECTION_CODES.find((known) => known === code);
}
