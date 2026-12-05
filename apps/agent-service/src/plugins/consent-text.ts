import type { CapabilityPendingRequest, PluginInstallPreview } from '@atd/agent-contracts';
import { localize, type InstalledPlugin } from '@atd/plugin-kit';

/** A plugin's text for `language`: `%key%` references resolved from its locale tables (C2). */
export function pluginText(installed: InstalledPlugin, value: string, language: string): string {
  return localize(installed.plugin.atd?.locales, value, language);
}

/** A waiting request with its purposes in the UI language. */
export function localizedRequest(
  text: (value: string) => string,
  request: CapabilityPendingRequest,
): CapabilityPendingRequest {
  return {
    ...request,
    purposes: request.purposes.map((item) => ({
      op: item.op,
      purpose: text(item.purpose).slice(0, 2000),
    })),
  };
}

/**
 * An install preview as the settings window shows it: capability purposes (in the review document
 * and in the change against the reviewed scope) resolved for `language`, as the plugin page shows
 * them once installed. Installing reads the staged preview by id, so this display copy changes
 * nothing that gets installed.
 */
export function localizedPreview(
  preview: PluginInstallPreview,
  language: string,
): PluginInstallPreview {
  const locales = preview.plugin.atd?.locales;
  const text = <T extends { purpose: string }>(item: T): T => ({
    ...item,
    purpose: localize(locales, item.purpose, language),
  });
  const { diff } = preview.permissions;
  return {
    ...preview,
    review: { ...preview.review, capabilities: preview.review.capabilities.map(text) },
    permissions: {
      ...preview.permissions,
      diff: {
        ...diff,
        capabilities: {
          added: diff.capabilities.added.map(text),
          removed: diff.capabilities.removed.map(text),
        },
      },
    },
  };
}
