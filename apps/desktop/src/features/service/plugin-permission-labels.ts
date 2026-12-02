import {
  AppWindow,
  Bell,
  Bot,
  Brain,
  CircleCheck,
  Clipboard,
  Database,
  FolderOpen,
  Globe,
  Hand,
  KeyRound,
  Link,
  MousePointerClick,
  PanelTop,
  Play,
  Plug,
  Search,
  ShieldAlert,
  Sparkles,
  TextSelect,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CAPABILITY_ANY_HOST,
  type CapabilityModuleId,
  type CapabilityTier,
  type PluginPermissionEntry,
} from '@atd/agent-contracts';

/** Each module's icon in a permission row. */
export const MODULE_ICONS: Record<CapabilityModuleId, LucideIcon> = {
  ai: Sparkles,
  agent: Bot,
  memory: Brain,
  web: Search,
  net: Globe,
  mcp: Plug,
  files: FolderOpen,
  clipboard: Clipboard,
  selection: TextSelect,
  links: Link,
  notifications: Bell,
  status: PanelTop,
  ui: AppWindow,
  resources: Database,
  computer: MousePointerClick,
};

/** Each tier's icon beside its group title. */
export const TIER_ICONS: Record<CapabilityTier, LucideIcon> = {
  sensitive: ShieldAlert,
  grant: KeyRound,
  gesture: Hand,
  open: CircleCheck,
};

/**
 * Hook events by locale key: an event id contains dots, which i18next reads as nesting. Events
 * missing here are ones this build does not dispatch; the service lists them as unsupported.
 */
const HOOK_KEYS = {
  'prompt.compose': 'promptCompose',
  'turn.end': 'turnEnd',
  'run.end': 'runEnd',
  'model.select': 'modelSelect',
  'input.transform': 'inputTransform',
  'context.inject': 'contextInject',
  'tool.before': 'toolBefore',
  'tool.after': 'toolAfter',
  'compact.before': 'compactBefore',
} as const;

const isHookEvent = (event: string): event is keyof typeof HOOK_KEYS =>
  Object.hasOwn(HOOK_KEYS, event);

/** The icons of the rows that are not a module: a hook, and keeping the runtime running. */
export const ENTRY_ICONS = { hook: Webhook, resident: Play } as const;

/**
 * How a permission reads in the consent dialog, the plugin page and the install preview: module,
 * hook and tier names in the UI language, and the monospace detail that names exactly what is
 * declared (ops and hosts, a hook's event, mode and scopes). Purposes are the plugin's own text,
 * which the service resolves for the UI language.
 */
export function usePermissionLabels() {
  const { t } = useTranslation('plugins');
  const hosts = (list: readonly string[]) =>
    list.map((host) => (host === CAPABILITY_ANY_HOST ? t('consent.anyHost') : host)).join(', ');
  const hook = (event: string) =>
    isHookEvent(event) ? t(`consent.hooks.${HOOK_KEYS[event]}`) : event;
  return {
    hosts,
    hook,
    module: (module: CapabilityModuleId) => t(`consent.modules.${module}`),
    tier: (tier: CapabilityTier) => t(`consent.tiers.${tier}.title`),
    tierDescription: (tier: CapabilityTier) => t(`consent.tiers.${tier}.description`),
    title(entry: PluginPermissionEntry): string {
      if (entry.kind === 'module') return t(`consent.modules.${entry.module}`);
      return entry.kind === 'hook' ? hook(entry.event) : t('consent.resident.title');
    },
    /** The plugin's purposes for a module, its mode for a hook. */
    description(entry: PluginPermissionEntry): string {
      if (entry.kind === 'module') return [...new Set(entry.ops.map((op) => op.purpose))].join(' ');
      if (entry.kind === 'hook') return t(`consent.hookModes.${entry.mode}`);
      return t('consent.resident.description');
    },
    detail(entry: PluginPermissionEntry): string {
      if (entry.kind === 'resident') return 'runtime.resident';
      if (entry.kind === 'hook') {
        const scopes = entry.scopes?.map((scope) => t(`consent.scopes.${scope}`));
        return [entry.event, entry.mode, ...(scopes?.length ? [scopes.join(', ')] : [])].join(
          ' · ',
        );
      }
      const declared = [...new Set(entry.ops.flatMap((op) => op.hosts ?? []))];
      const ops = entry.ops.map((op) => op.op).join(', ');
      return declared.length ? `${ops} · ${hosts(declared)}` : ops;
    },
  };
}

export type PermissionLabels = ReturnType<typeof usePermissionLabels>;
