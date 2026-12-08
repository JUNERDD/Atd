import { Check, Ellipsis, ExternalLink, Info, Link, Link2, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MarketplaceCatalogEntry } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { Skeleton } from '@atd/ui/components/skeleton';
import { Spinner } from '@atd/ui/components/spinner';
import { IconButton } from '../../components/icon-button';
import { ItemContextMenu, ItemMenuItem, ItemMenuSeparator } from '../../components/item-menu';
import { TextPlaceholder } from '../../components/loading-placeholder';
import { showErrorToast, showToast } from '../../components/toast-store';
import '../../components/list-card.css';
import '../../components/open-row.css';
import { MarketplaceBrand } from './marketplace-brand';
import { requestPluginConnect } from './plugin-connect-bus';
import { pickMarketplaceText } from './use-marketplace-catalog';

const MARKETPLACE_PLUGIN_BASE_URL = 'https://atd.best/plugins/';

function needsConnection(entry: MarketplaceCatalogEntry): boolean {
  return (
    entry.installed &&
    entry.enabled &&
    (entry.connectionState === 'auth_required' ||
      entry.connectionState === 'needs_config' ||
      entry.connectionState === 'needs_approval')
  );
}

/**
 * One official catalog entry (`App / Marketplace card · Rhea`, Figma `5157:3`): fixed light brand
 * tile on the left, localized title and single-line tagline in the middle, primary state action
 * (`+` / `Connect` / `✓`) and More menu on the right. Right-click / Control-click and the More
 * menu share one `ItemMenuItem` list so the two entry points never drift.
 */
export function MarketplaceCard({
  entry,
  connected,
  installing,
  onInstantAdd,
  onOpenPlugin,
  onReviewInstall,
  onUninstall,
}: {
  entry: MarketplaceCatalogEntry;
  connected: boolean;
  installing: boolean;
  onInstantAdd: (entry: MarketplaceCatalogEntry) => void;
  onOpenPlugin: (pluginId: string) => void;
  onReviewInstall: (pluginId: string) => void;
  onUninstall: (pluginId: string, name: string) => void;
}) {
  const { t, i18n } = useTranslation('settings');
  const language = i18n.resolvedLanguage ?? i18n.language;
  const title = pickMarketplaceText(entry.title, language);
  const tagline = pickMarketplaceText(entry.tagline, language);
  const pluginUrl = `${MARKETPLACE_PLUGIN_BASE_URL}${encodeURIComponent(entry.id)}`;
  const waitingConnect = needsConnection(entry);

  function handleAdd() {
    if (!connected || installing) return;
    if (entry.layer > 1) {
      onReviewInstall(entry.id);
      return;
    }
    if (entry.setupKind === 'instant') {
      onInstantAdd(entry);
      return;
    }
    requestPluginConnect({ pluginId: entry.id, mode: 'add' });
  }

  function handleConnect() {
    if (!connected) return;
    const serverId = entry.mcpServerIds[0];
    requestPluginConnect({
      pluginId: entry.id,
      mode: entry.connectionState === 'needs_config' ? 'config' : 'auth',
      ...(serverId ? { serverId } : {}),
    });
  }

  function handleOpenCard() {
    if (entry.installed) {
      onOpenPlugin(entry.id);
      return;
    }
    if (!connected || installing) return;
    if (entry.layer > 1) {
      onReviewInstall(entry.id);
      return;
    }
    requestPluginConnect({ pluginId: entry.id, mode: 'add' });
  }

  function handleCopyLink() {
    const write = window.desktop?.agent
      ? window.desktop.agent.copy(pluginUrl)
      : navigator.clipboard.writeText(pluginUrl);
    void write.then(
      () =>
        showToast({
          kind: 'info',
          text: t('extensions.marketplace.linkCopied', { name: title }),
        }),
      (error: unknown) => showErrorToast(error),
    );
  }

  function handleOpenWebsite() {
    const open = window.desktop?.agent?.openLink(pluginUrl);
    if (!open) return;
    void open.catch((error: unknown) => showErrorToast(error));
  }

  const menu = (
    <>
      {entry.installed ? (
        <>
          {waitingConnect ? (
            <ItemMenuItem disabled={!connected} onSelect={handleConnect}>
              <Link2 />
              {t('extensions.marketplace.connectAction')}
            </ItemMenuItem>
          ) : null}
          <ItemMenuItem onSelect={() => onOpenPlugin(entry.id)}>
            <Info />
            {t('extensions.viewDetails')}
          </ItemMenuItem>
        </>
      ) : (
        <ItemMenuItem disabled={!connected || installing} onSelect={handleAdd}>
          <Plus />
          {t('extensions.marketplace.addLabel')}
        </ItemMenuItem>
      )}
      <ItemMenuSeparator />
      <ItemMenuItem onSelect={handleCopyLink}>
        <Link />
        {t('extensions.marketplace.copyLink')}
      </ItemMenuItem>
      <ItemMenuItem onSelect={handleOpenWebsite}>
        <ExternalLink />
        {t('extensions.marketplace.openWebsite')}
      </ItemMenuItem>
      {entry.installed ? (
        <>
          <ItemMenuSeparator />
          <ItemMenuItem
            variant="destructive"
            disabled={!connected}
            onSelect={() => onUninstall(entry.id, title)}
          >
            <Trash2 />
            {t('extensions.plugins.uninstall')}
          </ItemMenuItem>
        </>
      ) : null}
    </>
  );

  const primaryAction = !entry.installed ? (
    <IconButton
      variant="outline"
      label={
        installing
          ? t('extensions.marketplace.addingAction', { name: title })
          : t('extensions.marketplace.addAction', { name: title })
      }
      disabled={!connected || installing}
      aria-busy={installing || undefined}
      onClick={handleAdd}
    >
      {installing ? <Spinner /> : <Plus />}
    </IconButton>
  ) : waitingConnect ? (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className="px-2.5 text-xs"
      disabled={!connected}
      aria-label={t('extensions.marketplace.connectActionFor', { name: title })}
      onClick={handleConnect}
    >
      {t('extensions.marketplace.connectAction')}
    </Button>
  ) : (
    <IconButton
      label={t('extensions.marketplace.addedAction')}
      aria-label={t('extensions.marketplace.addedActionFor', { name: title })}
      className="text-muted-foreground"
      onClick={() => onOpenPlugin(entry.id)}
    >
      <Check />
    </IconButton>
  );

  return (
    <li className="list-card-cell" aria-busy={installing || undefined}>
      <ItemContextMenu menu={menu}>
        <Card size="sm" className="list-card open-row py-3">
          <button
            type="button"
            className="open-row-button"
            aria-label={
              entry.installed
                ? t('extensions.viewDetailsFor', { name: title })
                : t('extensions.marketplace.addAction', { name: title })
            }
            disabled={!entry.installed && (!connected || installing)}
            onClick={handleOpenCard}
          />
          <div className="flex min-w-0 items-center gap-2.5 px-3">
            <MarketplaceBrand icon={entry.icon} category={entry.category} name={title} size="md" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground" title={title}>
                {title}
              </p>
              <p className="truncate text-sm text-muted-foreground" title={tagline}>
                {tagline}
              </p>
            </div>
            <div data-slot="item-actions" className="flex shrink-0 items-center gap-0.5">
              {primaryAction}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    label={t('extensions.more')}
                    aria-label={t('extensions.moreActionsFor', { name: title })}
                    tooltip={false}
                  >
                    <Ellipsis />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </Card>
      </ItemContextMenu>
    </li>
  );
}

/** Loading skeleton matching `MarketplaceCard`'s single-row Rhea geometry. */
export function MarketplaceCardPlaceholder({ wideTitle = false }: { wideTitle?: boolean }) {
  return (
    <li className="list-card-cell">
      <Card size="sm" className="list-card py-3">
        <div className="flex min-w-0 items-center gap-2.5 px-3">
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <TextPlaceholder width={wideTitle ? 'twoFifths' : 'third'} />
            <TextPlaceholder size="xs" width={wideTitle ? 'threeFifths' : 'twoThirds'} />
          </div>
          <Skeleton className="size-7 shrink-0 rounded-2xl" />
        </div>
      </Card>
    </li>
  );
}
