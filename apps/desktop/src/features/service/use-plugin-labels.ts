import { useTranslation } from 'react-i18next';
import type { PluginItemKind, PluginSummary } from '@atd/agent-contracts';
import type { PluginSourceBadge } from './plugin-rows';

type HostKey = 'core' | 'personal' | 'shared';

/** Host plugins this app ships, named in the UI language rather than the service's English. */
const HOST_KEYS = new Map<string, HostKey>([
  ['builtin:core', 'core'],
  ['user', 'personal'],
  ['shared:agents-skills', 'shared'],
]);

/**
 * Every item kind in the order a plugin's contents are summarized: the kinds its page lists, in
 * the page's order, then the rest. Being a record over every kind, a new kind cannot be left out.
 */
const KIND_ORDER: Record<PluginItemKind, true> = {
  command: true,
  skill: true,
  agent: true,
  mcp: true,
  memory: true,
  preset: true,
  instruction: true,
  rule: true,
  theme: true,
  automation: true,
  tool: true,
  hook: true,
  view: true,
  surface: true,
  statusItem: true,
  trigger: true,
};

function isKind(key: string): key is PluginItemKind {
  return Object.hasOwn(KIND_ORDER, key);
}

const KINDS = Object.keys(KIND_ORDER).filter(isKind);

/** The kinds a plugin bundle holds as components (Personal's memory is not one). */
export type PluginComponentKind = Exclude<PluginItemKind, 'memory'>;
export const COMPONENT_KINDS = KINDS.filter(
  (kind): kind is PluginComponentKind => kind !== 'memory',
);

/**
 * How a plugin reads in the list, its page and search: its name and description (translated for
 * the host plugins this app ships; an installed plugin's own text is shown as it is), a
 * plural-aware contents summary, and its source label.
 */
export function usePluginLabels() {
  const { t } = useTranslation('settings');
  const summary = (counts: PluginSummary['counts']) =>
    KINDS.flatMap((kind) => {
      if (!counts[kind]) return [];
      // Memory is one store, so it is named rather than counted.
      if (kind === 'memory') return [t('extensions.plugins.kinds.memory')];
      return [t(`extensions.plugins.count.${kind}`, { count: counts[kind] })];
    }).join(' · ');
  return {
    name(plugin: Pick<PluginSummary, 'id' | 'name' | 'displayName'>): string {
      const key = HOST_KEYS.get(plugin.id);
      return key ? t(`extensions.plugins.host.${key}.name`) : plugin.displayName || plugin.name;
    },
    description(plugin: Pick<PluginSummary, 'id' | 'description'>): string {
      const key = HOST_KEYS.get(plugin.id);
      return key ? t(`extensions.plugins.host.${key}.description`) : plugin.description;
    },
    /** "2 commands · 3 skills · Memory · 1 rule"; empty kinds are left out. */
    contents(counts: PluginSummary['counts']): string {
      return summary(counts) || t('extensions.plugins.noContents');
    },
    /** "3 skills" for a count of one kind of component. */
    count(kind: PluginComponentKind, count: number): string {
      return t(`extensions.plugins.count.${kind}`, { count });
    },
    source(badge: PluginSourceBadge): string {
      return t(`extensions.plugins.source.${badge}`);
    },
  };
}
