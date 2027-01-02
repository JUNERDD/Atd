import { RESERVED_SHORTCUT_IDS } from '@atd/agent-contracts';
import type { ParseKeys } from 'i18next';
import { Languages, type LucideIcon } from 'lucide-react';
import { appearanceSearchEntries } from './appearance-search-entries';
import { clipboardSearchEntries } from './clipboard-search-entries';
import { computerSearchEntries } from './computer-search-entries';
import { diagnosticsSearchEntries } from '../diagnostics/diagnostics-search-entries';
import { conversationSearchEntries } from './conversation-search-entries';
import { notificationSearchEntries } from './notification-search-entries';
import { providerSearchEntries } from './provider-search-entries';
import { recordingSearchEntries } from './recording-search-entries';
import { screenshotSearchEntries } from './screenshot-search-entries';
import { selectionToolbarSearchEntries } from './selection-toolbar-search-entries';
import { telemetrySearchEntries } from './telemetry-search-entries';
import { GENERAL_FEATURES, type SettingsSearchPage } from './settings-navigation';
import type { SettingsSectionId } from './settings-sections';

/** The namespaces whose existing copy the index reuses; `settings` is the default one. */
export const SEARCH_NAMESPACES = [
  'settings',
  'clipboard',
  'addons',
  'commands',
  'memory',
  'automations',
  'diagnostics',
] as const;
export type SearchKey = ParseKeys<typeof SEARCH_NAMESPACES>;

/**
 * One findable setting or group. Copy is referenced by i18n key so the labels and descriptions the
 * pages already show are the ones searched; `keywords` is a space-separated list of aliases
 * (`search.keywords.*`) for words the visible copy does not contain.
 */
export interface SettingsSearchEntry {
  id: string;
  /** The section the entry lives in; null for a control outside every section, such as the header. */
  section: SettingsSectionId | null;
  /** The `data-settings-anchor` to reveal; without one the section page opens at its top. */
  anchor?: string;
  /** The section's sub-page the anchor is on, which opens first. */
  page?: SettingsSearchPage;
  /** Replaces the section's icon in the results. */
  icon?: LucideIcon;
  label: SearchKey;
  description?: SearchKey;
  keywords: SearchKey;
}

/** Each section's own description, shown under its row in the results. */
export const SECTION_DESCRIPTIONS = {
  general: 'general.description',
  agent: 'agent.description',
  providers: 'providers.overview.description',
  permissions: 'permissions.description',
  privacy: 'telemetry.description',
  computer: 'computer.description',
  commands: 'commands:list.description',
  automations: 'automations:list.description',
  memory: 'memory:memory.description',
  extensions: 'extensions.plugins.description',
  diagnostics: 'diagnostics:overview.description',
  about: 'about.description',
} as const satisfies Record<SettingsSectionId, SearchKey>;

export const SECTION_KEYWORDS = {
  general: 'search.keywords.sectionGeneral',
  agent: 'search.keywords.sectionAgent',
  providers: 'search.keywords.sectionProviders',
  permissions: 'search.keywords.sectionPermissions',
  privacy: 'search.keywords.sectionPrivacy',
  computer: 'search.keywords.computer',
  commands: 'search.keywords.sectionCommands',
  automations: 'search.keywords.sectionAutomations',
  memory: 'search.keywords.sectionMemory',
  extensions: 'search.keywords.sectionExtensions',
  diagnostics: 'search.keywords.sectionDiagnostics',
  about: 'search.keywords.sectionAbout',
} as const satisfies Record<SettingsSectionId, SearchKey>;

/**
 * The settings inside the sections, in page order. The sections themselves are entries too (see
 * `useSettingsSearch`). Anchors exist only where the owning page marks them with
 * `data-settings-anchor`; entries of pages without markers open the section overview.
 */
export const settingsSearchEntries: readonly SettingsSearchEntry[] = [
  ...Object.values(GENERAL_FEATURES).map(({ page, label }): SettingsSearchEntry => ({
    id: `general-${page}`,
    section: 'general',
    page,
    label,
    keywords: 'general.features',
  })),
  ...selectionToolbarSearchEntries,
  ...clipboardSearchEntries,
  ...notificationSearchEntries,
  ...screenshotSearchEntries,
  ...recordingSearchEntries,
  ...RESERVED_SHORTCUT_IDS.map((action): SettingsSearchEntry => ({
    id: `shortcut-${action}`,
    section: 'general',
    ...(action === 'togglePanel'
      ? {}
      : { page: action === 'openClipboard' ? 'clipboard' : 'capture' }),
    anchor: `shortcut-${action}`,
    label: `shortcuts.actions.${action}.shortcut`,
    description: `shortcuts.actions.${action}.description`,
    keywords:
      action === 'openClipboard'
        ? 'search.keywords.clipboardShortcut'
        : 'search.keywords.shortcutAction',
  })),
  ...(
    ['cycleModelAlias', 'newConversation', 'openSettings', 'sendMessage', 'newLine'] as const
  ).map((action): SettingsSearchEntry => ({
    id: `shortcut-${action}`,
    section: 'general',
    page: 'keyboard',
    anchor: `shortcut-${action}`,
    label: `shortcuts.actions.${action}.label`,
    description: `shortcuts.actions.${action}.description`,
    keywords: 'search.keywords.shortcutAction',
  })),
  {
    id: 'shortcuts-restore-defaults',
    section: 'general',
    page: 'keyboard',
    anchor: 'shortcuts-restore-defaults',
    label: 'shortcuts.restoreDefaults',
    keywords: 'search.keywords.restoreDefaults',
  },
  ...appearanceSearchEntries,
  {
    id: 'window-open-at-login',
    section: 'general',
    anchor: 'settings-open-at-login',
    label: 'shortcuts.openAtLogin',
    description: 'shortcuts.preferenceNotes.openAtLogin',
    keywords: 'search.keywords.openAtLogin',
  },
  {
    id: 'window-show-in-dock',
    section: 'general',
    anchor: 'settings-show-in-dock',
    label: 'shortcuts.showInDock',
    description: 'shortcuts.preferenceNotes.showInDock',
    keywords: 'search.keywords.showInDock',
  },
  {
    id: 'window-always-on-top',
    section: 'general',
    anchor: 'settings-always-on-top',
    label: 'shortcuts.alwaysOnTop',
    description: 'shortcuts.preferenceNotes.alwaysOnTop',
    keywords: 'search.keywords.alwaysOnTop',
  },
  {
    id: 'window-panel-placement',
    section: 'general',
    anchor: 'settings-panel-placement',
    label: 'shortcuts.panelPlacement.title',
    description: 'shortcuts.panelPlacement.description',
    keywords: 'search.keywords.panelPlacement',
  },
  {
    id: 'window-mini-panel',
    section: 'general',
    anchor: 'settings-mini-panel',
    label: 'shortcuts.miniPanel',
    description: 'shortcuts.preferenceNotes.miniPanel',
    keywords: 'search.keywords.miniPanel',
  },
  {
    id: 'window-mini-panel-open',
    section: 'general',
    anchor: 'settings-mini-panel-open',
    label: 'shortcuts.miniPanelOpenOn.title',
    description: 'shortcuts.miniPanelOpenOn.description',
    keywords: 'search.keywords.miniPanelOpenOn',
  },
  ...(import.meta.env.DEV
    ? [
        {
          id: 'development-sync',
          section: 'general',
          anchor: 'development-sync',
          label: 'developmentSync.title',
          description: 'developmentSync.description',
          keywords: 'developmentSync.keywords',
        } satisfies SettingsSearchEntry,
      ]
    : []),
  ...conversationSearchEntries,
  ...providerSearchEntries,
  {
    id: 'permission-manual',
    section: 'permissions',
    anchor: 'permission-tier-manual',
    label: 'permissions.tiers.manual.label',
    description: 'permissions.tiers.manual.description',
    keywords: 'search.keywords.tierManual',
  },
  {
    id: 'permission-auto',
    section: 'permissions',
    anchor: 'permission-tier-auto',
    label: 'permissions.tiers.auto.label',
    description: 'permissions.tiers.auto.description',
    keywords: 'search.keywords.tierAuto',
  },
  {
    id: 'permission-always',
    section: 'permissions',
    anchor: 'permission-tier-always',
    label: 'permissions.tiers.always.label',
    description: 'permissions.tiers.always.description',
    keywords: 'search.keywords.tierAlways',
  },
  {
    id: 'shell-allowlist',
    section: 'permissions',
    anchor: 'shell-allowlist',
    label: 'permissions.shellAllowlist.title',
    description: 'permissions.shellAllowlist.description',
    keywords: 'search.keywords.allowlist',
  },
  ...telemetrySearchEntries,
  ...computerSearchEntries,
  {
    id: 'commands-new',
    section: 'commands',
    label: 'search.entries.newCommand',
    description: 'commands:list.description',
    keywords: 'search.keywords.newCommand',
  },
  {
    id: 'command-typing',
    section: 'commands',
    anchor: 'command-typing',
    label: 'commands:typing.label',
    description: 'commands:typing.description',
    keywords: 'search.keywords.commandTyping',
  },
  {
    id: 'command-typing-animation',
    section: 'commands',
    // Both typing switches live in the popover the footer's typing button opens.
    anchor: 'command-typing',
    label: 'commands:typingAnimation.label',
    description: 'commands:typingAnimation.description',
    keywords: 'search.keywords.commandTypingAnimation',
  },
  {
    id: 'automations-new',
    section: 'automations',
    label: 'search.entries.newAutomation',
    description: 'automations:list.description',
    keywords: 'search.keywords.newAutomation',
  },
  {
    // No anchor: the switch shows only once there is something to pause, at the section's top.
    id: 'automations-pause',
    section: 'automations',
    label: 'automations:list.pause',
    description: 'automations:list.pauseDescription',
    keywords: 'search.keywords.automationsPause',
  },
  {
    id: 'memory-learning',
    section: 'memory',
    label: 'memory:memory.learning.label',
    description: 'memory:memory.learning.description',
    keywords: 'search.keywords.memoryLearning',
  },
  {
    id: 'memory-create',
    section: 'memory',
    label: 'memory:memory.create.label',
    keywords: 'search.keywords.memoryCreate',
  },
  {
    id: 'memory-profile',
    section: 'memory',
    label: 'memory:memory.list.userProfile',
    keywords: 'search.keywords.memoryProfile',
  },
  {
    id: 'memory-corrections',
    section: 'memory',
    label: 'memory:memory.list.corrections',
    keywords: 'search.keywords.memoryCorrections',
  },
  {
    id: 'extensions-install-plugin',
    section: 'extensions',
    label: 'extensions.plugins.installPlugin',
    description: 'extensions.plugins.description',
    keywords: 'search.keywords.installPlugin',
  },
  {
    id: 'extensions-skills',
    section: 'extensions',
    label: 'extensions.plugins.kinds.skill',
    keywords: 'search.keywords.skills',
  },
  {
    id: 'extensions-subagents',
    section: 'extensions',
    label: 'extensions.plugins.kinds.agent',
    keywords: 'search.keywords.subagents',
  },
  {
    id: 'extensions-mcp',
    section: 'extensions',
    label: 'extensions.plugins.kinds.mcp',
    keywords: 'search.keywords.mcp',
  },
  ...diagnosticsSearchEntries,
  {
    id: 'about-release-notes',
    section: 'about',
    anchor: 'about-release-notes',
    label: 'about.releaseNotes',
    keywords: 'about.releaseNotesKeywords',
  },
  {
    id: 'about-check-updates',
    section: 'about',
    anchor: 'about-check-updates',
    label: 'about.updatesTitle',
    description: 'about.updatesNote',
    keywords: 'search.keywords.checkForUpdates',
  },
  {
    id: 'language',
    section: null,
    anchor: 'language',
    icon: Languages,
    label: 'language.label',
    keywords: 'search.keywords.language',
  },
];
