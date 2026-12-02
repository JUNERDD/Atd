import type { AppLanguage } from '@atd/agent-contracts';
import { localize, type InstalledPlugin, type PluginComponent } from '@atd/plugin-kit';
import type { Logger } from '../logging.js';
import { systemLanguage } from '../settings/language.js';
import { readStoredSettings } from '../settings/store.js';
import { unknownComponent } from './components.js';

/** What an item says about itself in a plugin's detail: a display title and a description. */
export interface ItemText {
  title?: string;
  description: string;
}

/**
 * The text of one installed component, with `%key%` texts resolved from the plugin's locale
 * tables for `language`. Every kind has its own branch; the Atd-only kinds describe what they
 * would do, since most have no description field of their own.
 */
export function componentText(
  plugin: InstalledPlugin,
  component: PluginComponent,
  language: string,
): ItemText {
  const text = (value: string) => localize(plugin.plugin.atd?.locales, value, language);
  const titled = (title: string | undefined, description: string): ItemText =>
    title === undefined ? { description } : { title: text(title), description };
  switch (component.kind) {
    case 'skill':
    case 'agent':
      return { description: component.description };
    case 'command':
      return titled(component.title, component.description || component.argumentHint || '');
    case 'mcp': {
      const { transport } = component;
      return {
        description:
          transport.type === 'stdio'
            ? [transport.command, ...transport.args].join(' ')
            : transport.url,
      };
    }
    case 'instruction':
      return { description: text(component.description ?? '') };
    case 'rule':
      return {
        description: component.reason
          ? text(component.reason)
          : `${component.tool}: ${component.effect}`,
      };
    case 'theme':
      return titled(component.title, '');
    case 'tool':
      return titled(component.title, component.description);
    case 'hook':
      return { description: `${component.event} · ${component.mode}` };
    case 'view':
      return titled(component.title, text(component.description ?? ''));
    case 'surface':
      return titled(component.title, component.type);
    case 'automation': {
      const trigger = component.trigger.kind;
      return titled(component.title, typeof trigger === 'string' ? trigger : '');
    }
    case 'preset':
      return titled(component.title, text(component.description ?? ''));
    case 'trigger':
      return titled(component.title, component.on.kind);
    case 'statusItem':
      return titled(component.title, component.symbol ?? '');
    default:
      return unknownComponent(component);
  }
}

let system: Promise<AppLanguage> | null = null;

/**
 * The language plugin texts are shown in: the stored setting, else the OS language the clients
 * resolve an unset setting to (read once per process). Settings that cannot be read fall back to
 * English, the plugins' own fallback language.
 */
export async function pluginTextLanguage(dataDir: string, log: Logger): Promise<AppLanguage> {
  try {
    const stored = (await readStoredSettings(dataDir))?.settings.language ?? null;
    if (stored) return stored;
  } catch (error) {
    log.warn('The language setting could not be read for plugin texts.', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 'en';
  }
  system ??= systemLanguage();
  return system;
}
