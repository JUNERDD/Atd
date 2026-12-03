import {
  AppWindow,
  CalendarClock,
  Hourglass,
  Monitor,
  Palette,
  Scale,
  ScrollText,
  Webhook,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { PluginItemKind } from '@atd/agent-contracts';

/**
 * The kinds a plugin page lists as plain rows: they have no page of their own, so a row shows the
 * item's name and description and its switch, and a click on it does nothing.
 */
export type PluginPlainKind = Exclude<
  PluginItemKind,
  'command' | 'skill' | 'agent' | 'mcp' | 'memory' | 'preset'
>;

/** Each plain kind's icon; being a record over the kinds, a new one cannot go without. */
export const PLAIN_KIND_ICONS: Record<PluginPlainKind, LucideIcon> = {
  tool: Wrench,
  hook: Webhook,
  instruction: ScrollText,
  rule: Scale,
  view: AppWindow,
  surface: Monitor,
  theme: Palette,
  statusItem: Hourglass,
  automation: CalendarClock,
  trigger: Zap,
};

export function isPlainKind(kind: string): kind is PluginPlainKind {
  return Object.hasOwn(PLAIN_KIND_ICONS, kind);
}

/** The plain kinds, in the order a plugin page's tabs list them. */
export const PLAIN_KINDS: readonly PluginPlainKind[] =
  Object.keys(PLAIN_KIND_ICONS).filter(isPlainKind);
