import { useCallback, useEffect, useState } from 'react';
import { isCommandId } from '../commands/open-command-settings';
import { USER_PLUGIN_ID } from '../service/plugin-rows';
import type {
  SettingsAutomationTarget,
  SettingsExtensionItem,
  SettingsPageTarget,
  SettingsSearchPage,
} from './settings-navigation';
import {
  findSettingsRoute,
  SETTINGS_APPS_ROUTE,
  settingsSections,
  shownSettingsSection,
  type SettingsRouteId,
  type SettingsSectionId,
} from './settings-sections';

/** A new settings window carries its editor or section target in the URL hash. */
function readHashParam(name: 'commandId' | 'section' | 'plugin' | 'review'): string | null {
  const hash = window.location.hash;
  if (!hash.startsWith('#settings?')) return null;
  return new URLSearchParams(hash.slice('#settings?'.length)).get(name);
}

function readCommandIdFromHash(): string | null {
  const commandId = readHashParam('commandId');
  return isCommandId(commandId) ? commandId : null;
}

function readSectionFromHash(): SettingsRouteId | null {
  const section = readHashParam('section');
  return section ? (findSettingsRoute(section) ?? null) : null;
}

/** A plugin page link: a click on a plugin notice opens the window at that plugin's page. */
function readPluginFromHash(): string | null {
  const pluginId = readHashParam('plugin');
  return pluginId && pluginId.length <= 128 ? pluginId : null;
}

/** agent-contracts `PluginPreviewIdSchema`, which the shell's `shell.present` already checked. */
const PREVIEW_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * An install review link: the service asked the shell to show a preview it made (`atd plugin
 * push`), and the window opens at its review.
 */
function readReviewFromHash(): string | null {
  const previewId = readHashParam('review');
  return previewId && PREVIEW_ID.test(previewId) ? previewId : null;
}

/** The section a new settings window starts on: a command link, a section link, or General. */
export function initialSettingsSection(): SettingsSectionId {
  if (readCommandIdFromHash()) return 'commands';
  if (readPluginFromHash() || readReviewFromHash()) return 'extensions';
  return shownSettingsSection(readSectionFromHash() ?? settingsSections[0].id);
}

/**
 * What a link asks of the Extensions list's Apps filter (`apps` section links, an app's "show in
 * Settings"): the filter alone (`appId` null) or one app's page in front of it. Each request has a
 * new nonce, as the other section links do.
 */
export interface SettingsAppsTarget {
  appId: string | null;
  nonce: number;
}

/** How the drawer is shown: closed, or open with focus on the section list or on the search. */
export type SettingsDrawerState = 'section' | 'search' | null;

/**
 * The shown settings section and the ways into it. The window opens at a command link's editor,
 * else at a section link's section, else at the first section. `leave` asks before a switch
 * discards unsaved edits (see `useSettingsUnsavedChanges`); while `locked` (a shortcut is being
 * recorded) nothing switches.
 */
export function useSettingsSection(
  locked: boolean,
  leave: (depth: number, proceed: () => void) => void,
) {
  // Only the shown section: each section keeps its own page history (`useSettingsPageHistory`).
  const [section, setSection] = useState<SettingsSectionId>(initialSettingsSection);
  const [visited, setVisited] = useState<readonly SettingsSectionId[]>([section]);
  const [commandTarget, setCommandTarget] = useState<{ id: string; nonce: number } | null>(() => {
    const id = readCommandIdFromHash();
    return id ? { id, nonce: 0 } : null;
  });
  const [memoryTarget, setMemoryTarget] = useState<{ id: string; nonce: number } | null>(null);
  const [automationTarget, setAutomationTarget] = useState<
    (SettingsAutomationTarget & { nonce: number }) | null
  >(null);
  const [extensionTarget, setExtensionTarget] = useState<
    (SettingsExtensionItem & { nonce: number }) | null
  >(null);
  // Starts above every section's initial link nonce (0), so the window's first plugin link opens.
  const [pluginTarget, setPluginTarget] = useState<{ pluginId: string; nonce: number } | null>(
    () => {
      const pluginId = readPluginFromHash();
      return pluginId ? { pluginId, nonce: 1 } : null;
    },
  );
  // As `pluginTarget`, for an install review the service asked for.
  const [reviewTarget, setReviewTarget] = useState<{ previewId: string; nonce: number } | null>(
    () => {
      const previewId = readReviewFromHash();
      return previewId ? { previewId, nonce: 1 } : null;
    },
  );
  // A window opened at the Apps destination starts on the Apps filter: nonce 1 is above the one
  // the Extensions section starts having handled (0), so its first render opens it.
  const [appsTarget, setAppsTarget] = useState<SettingsAppsTarget | null>(() =>
    readSectionFromHash() === SETTINGS_APPS_ROUTE ? { appId: null, nonce: 1 } : null,
  );
  const [pageTarget, setPageTarget] = useState<SettingsPageTarget | null>(null);
  const [drawer, setDrawer] = useState<SettingsDrawerState>(null);
  // Every way into a section (the list, search, a link) mounts it on its first visit.
  if (!visited.includes(section)) setVisited([...visited, section]);

  /**
   * Shows a section, then runs `then`; staying on the shown section never asks. Apps shows
   * Extensions at the list's Apps filter, which leaves any Extensions page, so it always asks.
   */
  const navigate = useCallback(
    (next: string, then?: () => void) => {
      const target = findSettingsRoute(next);
      if (locked || !target) return;
      const shown = shownSettingsSection(target);
      const show = () => {
        setSection(shown);
        setDrawer(null);
        if (shown !== target)
          setAppsTarget((current) => ({ appId: null, nonce: (current?.nonce ?? 1) + 1 }));
        then?.();
      };
      if (target === section) show();
      else leave(-1, show);
    },
    [locked, section, leave],
  );
  /**
   * Asks the section `target` for one of its pages (null: its top-level page), as a search result
   * does once `navigate` has shown it; see `SettingsPageTarget`.
   */
  const showPage = useCallback((target: SettingsSectionId, page: SettingsSearchPage | null) => {
    setPageTarget((current) => ({ section: target, page, nonce: (current?.nonce ?? 0) + 1 }));
  }, []);
  /**
   * Shows one command's editor; the task panel and plugin pages link to commands this way. Each
   * request has a new nonce, which the Commands section opens as a page of its history, so it
   * always leaves the page shown.
   */
  const showCommand = useCallback(
    (commandId: unknown) => {
      if (locked || !isCommandId(commandId)) return;
      leave(-1, () => {
        setSection('commands');
        setDrawer(null);
        setCommandTarget((current) => ({ id: commandId, nonce: (current?.nonce ?? 0) + 1 }));
      });
    },
    [locked, leave],
  );
  /** Shows one memory's editor, as `showCommand` does for a command. */
  const showMemory = useCallback(
    (entryId: string) => {
      if (locked) return;
      leave(-1, () => {
        setSection('memory');
        setDrawer(null);
        setMemoryTarget((current) => ({ id: entryId, nonce: (current?.nonce ?? 0) + 1 }));
      });
    },
    [locked, leave],
  );
  /**
   * Shows an automation's editor: a new one that runs one command ("Automate…" on a command's
   * row), or a saved one (a turn's artifact card).
   */
  const showAutomation = useCallback(
    (target: SettingsAutomationTarget) => {
      if (locked) return;
      leave(-1, () => {
        setSection('automations');
        setDrawer(null);
        setAutomationTarget((current) => ({ ...target, nonce: (current?.nonce ?? 0) + 1 }));
      });
    },
    [locked, leave],
  );
  /** Shows one Extensions item's page, as `showCommand` does for a command. */
  const showExtension = useCallback(
    (item: SettingsExtensionItem) => {
      if (locked) return;
      leave(-1, () => {
        setSection('extensions');
        setDrawer(null);
        setExtensionTarget((current) => ({ ...item, nonce: (current?.nonce ?? 0) + 1 }));
      });
    },
    [locked, leave],
  );
  /** Shows one plugin's page, as `showExtension` does for an item. */
  const showPlugin = useCallback(
    (pluginId: string) => {
      if (locked) return;
      leave(-1, () => {
        setSection('extensions');
        setDrawer(null);
        setPluginTarget((current) => ({ pluginId, nonce: (current?.nonce ?? 1) + 1 }));
      });
    },
    [locked, leave],
  );
  /** Shows the install review of a preview the service made, as `showPlugin` does a plugin. */
  const showReview = useCallback(
    (previewId: string) => {
      if (locked) return;
      leave(-1, () => {
        setSection('extensions');
        setDrawer(null);
        setReviewTarget((current) => ({ previewId, nonce: (current?.nonce ?? 1) + 1 }));
      });
    },
    [locked, leave],
  );
  /** Shows one app's page in Extensions, over the list's Apps filter. */
  const showApp = useCallback(
    (appId: string) => {
      if (locked) return;
      leave(-1, () => {
        setSection('extensions');
        setDrawer(null);
        setAppsTarget((current) => ({ appId, nonce: (current?.nonce ?? 1) + 1 }));
      });
    },
    [locked, leave],
  );
  // An app's "show in Settings" (the panel's My apps, the transcript's app card) asks for its page;
  // a window it opens receives the request on subscribing.
  useEffect(() => window.desktop?.apps?.onShowInSettings(showApp), [showApp]);
  // The task panel can request the editor for one command while this window is already open.
  useEffect(
    () => window.desktop?.settings.onOpenCommand?.((commandId) => showCommand(commandId)),
    [showCommand],
  );
  // The welcome guide asks an open window for one section (Providers).
  useEffect(
    () => window.desktop?.settings.onOpenSection?.((target) => navigate(target)),
    [navigate],
  );
  // A turn's artifact card in the task panel asks for one saved item's page, and a plugin's line
  // in the transcript for that plugin's page.
  useEffect(
    () =>
      window.desktop?.settings.onOpenItem?.((item) => {
        if (item.section === 'memory') showMemory(item.id);
        else if (item.section === 'automations') showAutomation({ automationId: item.id });
        else if ('plugin' in item) showPlugin(item.plugin);
        else showExtension({ pluginId: USER_PLUGIN_ID, kind: item.kind, name: item.name });
      }),
    [showMemory, showAutomation, showPlugin, showExtension],
  );
  // A click on a plugin notice asks this open window for that plugin's page.
  useEffect(() => window.desktop?.settings.onOpenPlugin?.(showPlugin), [showPlugin]);
  // `atd plugin push` asks this open window for the install review of the preview it made.
  useEffect(() => window.desktop?.settings.onOpenPluginReview?.(showReview), [showReview]);
  return {
    section,
    visited,
    commandTarget,
    memoryTarget,
    automationTarget,
    extensionTarget,
    pluginTarget,
    reviewTarget,
    appsTarget,
    pageTarget,
    drawer,
    setDrawer,
    navigate,
    showPage,
    showCommand,
    showMemory,
    showAutomation,
    showExtension,
  };
}
