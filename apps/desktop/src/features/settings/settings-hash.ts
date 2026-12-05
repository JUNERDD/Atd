import { isCommandId } from '../commands/open-command-settings';
import { isCatalogPluginSlug } from '../service/plugin-source';
import {
  findSettingsRoute,
  settingsSections,
  shownSettingsSection,
  type SettingsRouteId,
  type SettingsSectionId,
} from './settings-sections';

/** A new settings window carries its editor or section target in the URL hash. */
function readHashParam(
  name: 'commandId' | 'section' | 'plugin' | 'review' | 'install',
): string | null {
  const hash = window.location.hash;
  if (!hash.startsWith('#settings?')) return null;
  return new URLSearchParams(hash.slice('#settings?'.length)).get(name);
}

export function readCommandIdFromHash(): string | null {
  const commandId = readHashParam('commandId');
  return isCommandId(commandId) ? commandId : null;
}

export function readSectionFromHash(): SettingsRouteId | null {
  const section = readHashParam('section');
  return section ? (findSettingsRoute(section) ?? null) : null;
}

/** A plugin page link: a click on a plugin notice opens the window at that plugin's page. */
export function readPluginFromHash(): string | null {
  const pluginId = readHashParam('plugin');
  return pluginId && pluginId.length <= 128 ? pluginId : null;
}

/** agent-contracts `PluginPreviewIdSchema`, which the shell's `shell.present` already checked. */
const PREVIEW_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * An install review link: the service asked the shell to show a preview it made (`atd plugin
 * push`), and the window opens at its review.
 */
export function readReviewFromHash(): string | null {
  const previewId = readHashParam('review');
  return previewId && PREVIEW_ID.test(previewId) ? previewId : null;
}

/**
 * A catalog plugin install link: an `atd://plugins/<slug>` deep link opened the window to fetch
 * and review that catalog plugin before installing.
 */
export function readInstallFromHash(): string | null {
  const slug = readHashParam('install');
  return slug && isCatalogPluginSlug(slug) ? slug : null;
}

/** The section a new settings window starts on: a command link, a plugin/install link, or General. */
export function initialSettingsSection(): SettingsSectionId {
  if (readCommandIdFromHash()) return 'commands';
  if (readPluginFromHash() || readReviewFromHash() || readInstallFromHash()) return 'extensions';
  return shownSettingsSection(readSectionFromHash() ?? settingsSections[0].id);
}
