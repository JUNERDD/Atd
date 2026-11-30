import { createElement } from 'react';
import { lazyWithPreload } from '../../lib/lazy-with-preload';
import type { PanelView } from '../agent/use-task-panel';
import {
  whenChromeFolderInstalled,
  whenChromePaired,
  whenChromeReadyToPair,
} from './panel-modal-chrome-rules';
import {
  afterOnboarding,
  allRules,
  anyRule,
  notDismissedInRevision,
  oncePerRevision,
  onPanelViews,
  onlyMacOSDesktop,
  whenAllMacPermissionsGranted,
  whenMacPermissionsLoaded,
  whenMissingMacPermissions,
  whenMissingModelCredentials,
  whenModelCredentialsHealthy,
  type PanelModalDefinition,
} from './panel-modal-rules';

const panelModal = lazyWithPreload(() =>
  import('./panel-modal').then((module) => module.PanelModal),
);
const notarizationReauth = lazyWithPreload(() =>
  import('./notarization-reauth-modal').then((module) => module.NotarizationReauthModal),
);
const chromeExtensionSetup = lazyWithPreload(() =>
  import('./chrome-extension-setup-modal').then((module) => module.ChromeExtensionSetupModal),
);

export const PanelModal = panelModal.Component;
const NotarizationReauthModal = notarizationReauth.Component;
const ChromeExtensionSetupModal = chromeExtensionSetup.Component;

/** Preloads the modal carousel shell and slide chunks after the panel's first frame settles. */
export function preloadPanelModals(): Promise<unknown> {
  return Promise.all([
    panelModal.preload(),
    notarizationReauth.preload(),
    chromeExtensionSetup.preload(),
  ]);
}

/** The main-panel views where a modal may open by itself: every one but `input`. */
const MAIN_PANEL_VIEWS: readonly PanelView[] = ['new', 'task', 'history', 'apps'];

/**
 * Declarative registry of main-panel feature modals, newest first: modals that open together, and
 * the menu's reopened deck, keep this order, so the newest is leftmost. Add a new modal at the top
 * and tune its popup timing with composable rules (`oncePerRevision`, `cooldownHours`,
 * `maxImpressions`, etc.); bump `revision` whenever a notice (such as a future certificate
 * rotation) should re-prompt users, and move it to the top with that rollout.
 */
export const PANEL_MODAL_DEFINITIONS: readonly PanelModalDefinition[] = [
  {
    // Once, when Atd for Chrome can be set up from the folder the shell keeps and no browser
    // profile is paired; it completes when one is, and the menu reopens it while the folder is there.
    id: 'chrome-extension-setup',
    revision: 1,
    hasMedia: true,
    reopenable: allRules(onlyMacOSDesktop(), whenChromeFolderInstalled()),
    rule: allRules(
      onlyMacOSDesktop(),
      afterOnboarding(),
      onPanelViews(MAIN_PANEL_VIEWS),
      oncePerRevision(),
      whenChromeReadyToPair(),
    ),
    resolved: whenChromePaired(),
    render: ({ onDismiss }) => createElement(ChromeExtensionSetupModal, { onDismiss }),
  },
  {
    id: 'notarization-reauth',
    revision: 1,
    hasMedia: true,
    reopenable: onlyMacOSDesktop(),
    rule: allRules(
      onlyMacOSDesktop(),
      afterOnboarding(),
      onPanelViews(MAIN_PANEL_VIEWS),
      whenMacPermissionsLoaded(['accessibility', 'screenRecording']),
      anyRule(
        allRules(
          oncePerRevision(),
          whenMissingMacPermissions(['accessibility', 'screenRecording']),
        ),
        allRules(notDismissedInRevision(), whenMissingModelCredentials()),
      ),
    ),
    unresolved: anyRule(
      whenMissingMacPermissions(['accessibility', 'screenRecording']),
      whenMissingModelCredentials(),
    ),
    resolved: allRules(
      whenAllMacPermissionsGranted(['accessibility', 'screenRecording']),
      whenModelCredentialsHealthy(),
    ),
    render: ({ snapshot, onDismiss, onComplete }) =>
      createElement(NotarizationReauthModal, { snapshot, onDismiss, onComplete }),
  },
];
