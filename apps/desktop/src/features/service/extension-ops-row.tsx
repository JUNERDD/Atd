import type { ReactNode } from 'react';
import { Blocks, ChevronRight, Ellipsis, FolderCode, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry, PluginSummary } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { HighlightedText } from '@atd/ui/components/highlighted-text';
import { Skeleton } from '@atd/ui/components/skeleton';
import type { FieldsMatch } from '@atd/ui/lib/fuzzy-match';
import { cn } from '@atd/ui/lib/utils';
import { IconButton } from '../../components/icon-button';
import { ItemContextMenu } from '../../components/item-menu';
import { TextPlaceholder } from '../../components/loading-placeholder';
import '../../components/open-row.css';
import type { ExtensionAttention, ExtensionAttentionCode } from './extension-filter-model';
import { MarketplaceBrand } from './marketplace-brand';
import { OpsRowSwitch, OpsStatusIndicator, PluginIcon, PluginOpsMenu } from './plugin-card';
import { requestPluginConnect } from './plugin-connect-bus';
import type { ExtensionItemKind } from './use-extension-route';
import { usePluginLabels } from './use-plugin-labels';
import { canConfirmMcpApproval } from './use-service-mcp';

const PLACEHOLDER_TITLE_WIDTHS = ['twoFifths', 'third', 'half', 'quarter'] as const;
const PLACEHOLDER_DESC_WIDTHS = [
  'threeQuarters',
  'twoThirds',
  'fourFifths',
  'threeFifths',
] as const;

type PluginAttentionCode = Exclude<ExtensionAttentionCode, 'unmigrated'>;

const ATTENTION_ACTION_KEY = {
  incompatible: 'extensions.plugins.attention.incompatibleAction',
  review: 'extensions.plugins.attention.reviewAction',
  config: 'extensions.plugins.attention.configAction',
  auth: 'extensions.plugins.attention.authAction',
  approval: 'extensions.plugins.attention.approvalAction',
} as const satisfies Record<PluginAttentionCode, string>;

/** Calm grouped container (`rounded-2xl`, hairline border and row dividers via `extension-overview.css`). */
export function ExtensionOpsGroup({ children }: { children: ReactNode }) {
  return <ul className="extension-ops-group">{children}</ul>;
}

function PluginSourceGlyph({ source }: { source: PluginSummary['source'] }) {
  if (source?.kind === 'local') return <FolderCode />;
  if (source?.kind === 'git') return <GitBranch />;
  return <Blocks />;
}

/** Calm macOS operations row for an installed non-app plugin. */
export function ExtensionPluginOpsRow({
  plugin,
  catalogEntry,
  attention,
  availableUpdateVersion,
  match = null,
  connected,
  busy,
  onOpen,
  onEnabled,
  onUpdate,
  onConfigure,
  onUninstall,
  onOpenItem,
  onRequestMcpApproval,
}: {
  plugin: PluginSummary;
  catalogEntry: MarketplaceCatalogEntry | undefined;
  attention: ExtensionAttention | null;
  availableUpdateVersion: string | null;
  match?: FieldsMatch<'name' | 'description'> | null;
  connected: boolean;
  busy: boolean;
  onOpen: () => void;
  onEnabled: (enabled: boolean) => void;
  onUpdate: () => void;
  onConfigure: () => void;
  onUninstall: () => void;
  onOpenItem: (kind: ExtensionItemKind, name: string) => void;
  onRequestMcpApproval: (serverId: string) => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const name = labels.name(plugin);
  const description = labels.description(plugin);
  const dimmed = plugin.toggleable && !plugin.enabled;
  const locked = !connected || busy;

  const connectCatalog = (mode: 'auth' | 'config', serverId?: string) => {
    if (!catalogEntry) return;
    const resolvedServer = serverId ?? catalogEntry.mcpServerIds[0];
    requestPluginConnect({
      pluginId: catalogEntry.id,
      mode,
      ...(resolvedServer ? { serverId: resolvedServer } : {}),
    });
  };

  let quickAction: { label: string; disabled: boolean; onClick: () => void } | null = null;
  if (attention && attention.code !== 'unmigrated') {
    const label = t(ATTENTION_ACTION_KEY[attention.code]);
    switch (attention.code) {
      case 'incompatible':
      case 'review':
        quickAction = { label, disabled: false, onClick: onOpen };
        break;
      case 'config':
        quickAction = {
          label,
          disabled: catalogEntry ? locked : false,
          onClick: () =>
            catalogEntry ? connectCatalog('config', attention.serverId) : onConfigure(),
        };
        break;
      case 'auth':
        quickAction = {
          label,
          disabled: catalogEntry ? locked : false,
          onClick: () => {
            if (catalogEntry) connectCatalog('auth', attention.serverId);
            else if (attention.serverId) onOpenItem('mcp', attention.serverId);
            else onOpen();
          },
        };
        break;
      case 'approval': {
        const canApprove = Boolean(attention.serverId) && canConfirmMcpApproval();
        quickAction = {
          label,
          disabled: canApprove ? locked : false,
          onClick: () =>
            canApprove && attention.serverId ? onRequestMcpApproval(attention.serverId) : onOpen(),
        };
        break;
      }
      default: {
        const _exhaustive: never = attention.code;
        quickAction = _exhaustive;
      }
    }
  } else if (availableUpdateVersion) {
    quickAction = {
      label: t('extensions.plugins.attention.updateAction'),
      disabled: locked,
      onClick: onUpdate,
    };
  }

  const menu = (
    <PluginOpsMenu
      plugin={plugin}
      locked={locked}
      onOpen={onOpen}
      onUpdate={onUpdate}
      onConfigure={onConfigure}
      onUninstall={onUninstall}
    />
  );

  return (
    <ItemContextMenu menu={menu}>
      <li className="extension-ops-row open-row" aria-busy={busy || undefined}>
        <button
          type="button"
          className="open-row-button"
          aria-label={t('extensions.viewDetailsFor', { name })}
          onClick={onOpen}
        />
        {catalogEntry ? (
          <MarketplaceBrand
            icon={catalogEntry.icon}
            category={catalogEntry.category}
            name={name}
            size="md"
          />
        ) : (
          <span className="extension-entity-tile" aria-hidden>
            <PluginSourceGlyph source={plugin.source} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn('truncate text-sm font-medium', dimmed && 'opacity-55')}
              title={name}
            >
              <HighlightedText text={name} ranges={match?.ranges.name} />
            </span>
            <OpsStatusIndicator
              attention={attention}
              availableUpdateVersion={availableUpdateVersion}
            />
          </div>
          <p
            className={cn('mt-0.5 truncate text-xs text-muted-foreground', dimmed && 'opacity-50')}
            title={description || undefined}
          >
            {description ? (
              <HighlightedText text={description} ranges={match?.ranges.description} />
            ) : (
              t('extensions.detailNoDescription')
            )}
          </p>
        </div>
        <div data-slot="item-actions" className="flex shrink-0 items-center gap-2">
          {quickAction ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="rounded-xl"
              disabled={quickAction.disabled}
              onClick={quickAction.onClick}
            >
              {quickAction.label}
            </Button>
          ) : null}
          {plugin.toggleable ? (
            <OpsRowSwitch
              name={name}
              enabled={plugin.enabled}
              disabled={!connected || !plugin.enableable}
              pending={busy}
              onEnabledChange={onEnabled}
            />
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                label={t('extensions.more')}
                aria-label={t('extensions.moreActionsFor', { name })}
                tooltip={false}
                className="extension-row-more"
              >
                <Ellipsis />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
          </DropdownMenu>
        </div>
      </li>
    </ItemContextMenu>
  );
}

/** Calm macOS operations row for a built-in or workspace host plugin. */
export function ExtensionHostOpsRow({
  host,
  match = null,
  connected,
  busy,
  onOpen,
  onEnabled,
}: {
  host: PluginSummary;
  match?: FieldsMatch<'name' | 'description'> | null;
  connected: boolean;
  busy: boolean;
  onOpen: () => void;
  onEnabled: (enabled: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  const labels = usePluginLabels();
  const name = labels.name(host);
  const description = labels.description(host);
  const contents = labels.contents(host.counts);
  const dimmed = host.toggleable && !host.enabled;

  return (
    <li className="extension-ops-row open-row" aria-busy={busy || undefined}>
      <button
        type="button"
        className="open-row-button"
        aria-label={t('extensions.viewDetailsFor', { name })}
        onClick={onOpen}
      />
      <span className="extension-entity-tile" data-tone="muted" aria-hidden>
        <PluginIcon plugin={host} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('truncate text-sm font-medium', dimmed && 'opacity-55')} title={name}>
            <HighlightedText text={name} ranges={match?.ranges.name} />
          </span>
          <span className="truncate text-xs text-muted-foreground/75" title={contents}>
            {contents}
          </span>
        </div>
        <p
          className={cn('mt-0.5 truncate text-xs text-muted-foreground', dimmed && 'opacity-50')}
          title={description || undefined}
        >
          <HighlightedText text={description} ranges={match?.ranges.description} />
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {host.toggleable ? (
          <div data-slot="item-actions" className="inline-flex items-center">
            <OpsRowSwitch
              name={name}
              enabled={host.enabled}
              disabled={!connected || !host.enableable}
              pending={busy}
              onEnabledChange={onEnabled}
            />
          </div>
        ) : null}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" aria-hidden />
      </div>
    </li>
  );
}

/** Loading skeleton matching `.extension-ops-group` and calm operations rows. */
export function ExtensionOpsPlaceholder({ count = 4 }: { count?: number }) {
  return (
    <ExtensionOpsGroup>
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="extension-ops-row">
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1">
            <TextPlaceholder
              width={PLACEHOLDER_TITLE_WIDTHS[index % PLACEHOLDER_TITLE_WIDTHS.length] ?? 'half'}
            />
            <TextPlaceholder
              size="xs"
              width={PLACEHOLDER_DESC_WIDTHS[index % PLACEHOLDER_DESC_WIDTHS.length] ?? 'twoThirds'}
            />
          </div>
          <Skeleton className="h-5 w-8 shrink-0 rounded-full" />
        </li>
      ))}
    </ExtensionOpsGroup>
  );
}
