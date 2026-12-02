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
 * the page's order, then the kinds this version lists but does not use yet (the service keeps
 * them inert). Being a record over every kind, a new kind cannot be left out.
 */
const KIND_USE: Record<PluginItemKind, 'used' | 'unused'> = {
  command: 'used',
  skill: 'used',
  agent: 'used',
  mcp: 'used',
  memory: 'used',
  preset: 'used',
  instruction: 'used',
  rule: 'used',
  theme: 'used',
  automation: 'used',
  tool: 'unused',
  hook: 'unused',
  view: 'unused',
  surface: 'unused',
  statusItem: 'unused',
  trigger: 'unused',
};

function isKind(key: string): key is PluginItemKind {
  return Object.hasOwn(KIND_USE, key);
}

const KINDS = Object.keys(KIND_USE).filter(isKind);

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
  const summary = (counts: PluginSummary['counts'], use: 'used' | 'unused' | null) =>
    KINDS.flatMap((kind) => {
      if (!counts[kind] || (use && KIND_USE[kind] !== use)) return [];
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
      return summary(counts, null) || t('extensions.plugins.noContents');
    },
    /** The kinds a plugin holds that this version does not use yet, or empty when none. */
    unused(counts: PluginSummary['counts']): string {
      return summary(counts, 'unused');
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
