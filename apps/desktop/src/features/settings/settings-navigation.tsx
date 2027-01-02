import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { SettingsSectionId } from './settings-sections';

export const GENERAL_FEATURES = {
  selectionToolbar: { page: 'selectionToolbar', label: 'selectionToolbar.title' },
  clipboard: { page: 'clipboard', label: 'clipboard:title' },
  notifications: { page: 'notifications', label: 'notifications.title' },
  capture: { page: 'capture', label: 'general.capture' },
  keyboard: { page: 'keyboard', label: 'general.keyboard' },
} as const;
export type GeneralFeature = keyof typeof GENERAL_FEATURES;

/** A sub-page the settings search opens before revealing a setting on it. */
export type SettingsSearchPage =
  | 'panelBackground'
  | 'modelAliases'
  | 'telemetryPreview'
  | GeneralFeature;

/**
 * The page a search result enters its section at: `page`, or the section's top-level page when
 * null. Each request has a new nonce, which a section with sub-pages follows once by
 * resetting its page history there; the others ignore it.
 */
export interface SettingsPageTarget {
  section: SettingsSectionId;
  page: SettingsSearchPage | null;
  nonce: number;
}

/**
 * Shows a settings section. `then` runs once the section is shown, which waits for the user's
 * answer when an editor with unsaved changes would be left (`useSettingsUnsavedChanges`); it never
 * runs when they keep editing.
 */
export const SettingsNavigationContext = createContext<
  ((section: string, then?: () => void) => void) | null
>(null);
export function useSettingsNavigation() {
  const navigate = useContext(SettingsNavigationContext);
  if (!navigate) throw new Error('Settings navigation requires the settings window.');
  return navigate;
}

/** Opens the Commands section at one command's editor, as a deep link from the task panel does. */
export const SettingsCommandLinkContext = createContext<((commandId: string) => void) | null>(null);
export function useOpenSettingsCommand() {
  const open = useContext(SettingsCommandLinkContext);
  if (!open) throw new Error('Opening a command requires the settings window.');
  return open;
}

/**
 * What a link asks of the Automations section: a new automation running one command ("Automate…"
 * on a command), or one saved automation's page (a turn's artifact card).
 */
export type SettingsAutomationTarget = { commandId: string } | { automationId: string };

/** Opens the Automations section at a new automation's editor or at a saved automation. */
export const SettingsAutomationLinkContext = createContext<
  ((target: SettingsAutomationTarget) => void) | null
>(null);
export function useOpenSettingsAutomation() {
  const open = useContext(SettingsAutomationLinkContext);
  if (!open) throw new Error('Automating a command requires the settings window.');
  return open;
}

/** Opens the Memory section at one entry's editor, as Personal's Memory tab links there. */
export const SettingsMemoryLinkContext = createContext<((entryId: string) => void) | null>(null);
export function useOpenSettingsMemory() {
  const open = useContext(SettingsMemoryLinkContext);
  if (!open) throw new Error('Opening a memory requires the settings window.');
  return open;
}

/** One item page of Extensions: a plugin's skill, subagent or MCP server. */
export interface SettingsExtensionItem {
  pluginId: string;
  kind: 'skill' | 'agent' | 'mcp';
  name: string;
}

/**
 * Opens Extensions at one item's page, with its plugin's page behind it. The settings window
 * provides it to the sections that link to an item: Memory, where accepting a skill suggestion
 * opens the skill it created.
 */
export const SettingsExtensionLinkContext = createContext<
  ((item: SettingsExtensionItem) => void) | null
>(null);
export function useOpenSettingsExtension() {
  const open = useContext(SettingsExtensionLinkContext);
  if (!open) throw new Error('Opening an extension requires the settings window.');
  return open;
}

/**
 * Whether the enclosing settings section is the one shown; pages outside the window count as
 * shown. Only `useSettingsSectionExit` reads it: a hidden section (an `Activity` in the background)
 * runs no effects, so effects need no check of their own.
 */
export const SettingsSectionActiveContext = createContext(true);

/**
 * Runs `reset` while rendering once the enclosing section is left. Sections stay mounted in the
 * background to keep their data, so each page returns its own view state (page history, search,
 * segment) to the initial top-level page here; switching back then shows that page afresh. It
 * resets during the hidden render rather than in an effect cleanup, so a link that enters the
 * section at a page (queued after the leave) is never undone. `reset` may only update the calling
 * component's state.
 */
export function useSettingsSectionExit(reset: () => void) {
  const active = useContext(SettingsSectionActiveContext);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (!active) reset();
  }
}

/**
 * A page that replaces its section's overview (an editor, a plugin's details), as its
 * `SettingsHeading` reports it for the content header's breadcrumb.
 */
export interface SettingsSubpage {
  title: string;
  /** Accessible name of the header's Back while the page is shown, such as "Back to commands". */
  backLabel?: string;
}

/** The shown section's page history, as the content header's Back and Forward drive it. */
export interface SettingsPageControls {
  /** How many pages Back can return through: 0 on the section's overview. */
  depth: number;
  canGoBack: boolean;
  canGoForward: boolean;
  back: () => void;
  forward: () => void;
}

/** Registers the shown sub-page with the window's content header; see `useSettingsSubpage`. */
export const SettingsSubpageContext = createContext<((page: SettingsSubpage) => () => void) | null>(
  null,
);

/** Registers the shown section's page history with the window; see `useSettingsPageHistory`. */
export const SettingsPageHistoryContext = createContext<
  ((controls: SettingsPageControls) => () => void) | null
>(null);

/**
 * The window's side of a registration context: the latest value registered and not yet removed,
 * so the entering page's registration wins over the leaving page's cleanup in the same commit.
 * `latest` reads it outside rendering, already updated by registrations in the current commit.
 */
export function useSettingsRegistry<Value>() {
  const [entries, setEntries] = useState<readonly { id: number; value: Value }[]>([]);
  const current = useRef(entries);
  const nextId = useRef(0);
  const update = useCallback((next: readonly { id: number; value: Value }[]) => {
    current.current = next;
    setEntries(next);
  }, []);
  const register = useCallback(
    (value: Value) => {
      const id = nextId.current++;
      update([...current.current, { id, value }]);
      return () => update(current.current.filter((entry) => entry.id !== id));
    },
    [update],
  );
  const latest = useCallback(() => current.current.at(-1)?.value ?? null, []);
  return [entries.at(-1)?.value ?? null, register, latest] as const;
}

/**
 * Reports a sub-page to the settings window while its section is shown: the content header then
 * names the page in its breadcrumb and labels Back for it. The section's page history, not the
 * page, answers Back. `null` reports nothing, as for a section's overview.
 */
export function useSettingsSubpage(page: SettingsSubpage | null) {
  const register = useContext(SettingsSubpageContext);
  if (page && !register) throw new Error('A settings sub-page requires the settings window.');
  const title = page?.title;
  const backLabel = page?.backLabel;
  // A layout effect, so the header never paints a page that has just closed or a stale section;
  // a hidden section's registration ends with its effects.
  useLayoutEffect(() => {
    if (!register || title === undefined) return;
    return register({ title, ...(backLabel === undefined ? {} : { backLabel }) });
  }, [register, title, backLabel]);
}
