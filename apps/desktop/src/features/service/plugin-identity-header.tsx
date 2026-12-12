import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  Copy,
  Ellipsis,
  ExternalLink,
  LogIn,
  RefreshCw,
  Server,
  Settings2,
  ShieldOff,
  Trash2,
  Unlink,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  MarketplaceCatalogEntry,
  PluginInstallPreview,
  PluginSummary,
} from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import { cn } from '@atd/ui/lib/utils';
import { IconButton } from '../../components/icon-button';
import { showErrorToast, showToast } from '../../components/toast-store';
import './extension-overview.css';
import { OpsRowSwitch } from './plugin-card';
import type { PluginConnectRenderSlot } from './plugin-connect-card';
import { PluginPageIcon } from './plugin-metadata-disclosure';
import './plugin-page-flow.css';
import { fetchableSource, pluginSourceText } from './plugin-rows';
import type { PluginInlineStatus, PluginInlineStatusTone } from './use-plugin-page-state';

const STATUS_TEXT_CLASS: Record<PluginInlineStatusTone, string> = {
  green: 'text-status-green',
  amber: 'text-status-amber',
  blue: 'text-status-blue',
  red: 'text-destructive',
  muted: 'text-muted-foreground',
};

interface OverflowMenuEntry {
  key: string;
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  destructive?: boolean;
  onSelect: () => void;
}

export interface PluginIdentityHeaderProps {
  plugin: PluginSummary | null;
  catalogEntry: MarketplaceCatalogEntry | null;
  name: string;
  version: string | undefined;
  description: string | undefined;
  status: PluginInlineStatus | null;
  connectSlot: PluginConnectRenderSlot | null;
  connected: boolean;
  pluginBusy: boolean;
  appDeleteBusy: boolean;
  availableUpdateVersion: string | null;
  homepageUrl?: string | undefined;
  onEnabledChange: (enabled: boolean) => void;
  onReauthenticate?: (() => void) | undefined;
  onSignIn?: (() => void) | undefined;
  onDisconnect?: (() => void) | undefined;
  onEditCredentials?: (() => void) | undefined;
  onWithdrawApproval?: (() => void) | undefined;
  onOpenServerDetails?: (() => void) | undefined;
  onOpenApp?: (() => void) | undefined;
  onUpdate?: (() => void) | undefined;
  onDeleteOrUninstall?: (() => void) | undefined;
}

function optionalMenuEntry(
  key: string,
  icon: ReactNode,
  label: string,
  onSelect: (() => void) | undefined,
  opts?: { disabled?: boolean; destructive?: boolean },
): OverflowMenuEntry | null {
  return onSelect ? { key, icon, label, onSelect, ...opts } : null;
}

const compactEntries = (entries: readonly (OverflowMenuEntry | null)[]) =>
  entries.filter((entry): entry is OverflowMenuEntry => entry !== null);

function safeHttpsUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function openExternalUrl(url: string) {
  void window.desktop?.agent?.openLink(url)?.catch((error: unknown) => showErrorToast(error));
}

function copyablePluginSource(
  plugin: PluginSummary | null,
  catalogEntry: MarketplaceCatalogEntry | null,
  preview: PluginInstallPreview | null,
): string | null {
  const raw =
    plugin?.source ??
    (catalogEntry ? { kind: 'catalog' as const, id: catalogEntry.id } : preview?.source);
  const fetchable = raw ? fetchableSource(raw) : null;
  return fetchable ? pluginSourceText(fetchable) : null;
}

/**
 * Borderless Scheme A identity header for `ExtensionPluginPage`: brand/entity tile beside stacked
 * title + mono `v{version}` + 3-line clamped tagline, with trailing connect actions or inline
 * status dot + switch + contextual overflow menu.
 */
export function PluginIdentityHeader(props: PluginIdentityHeaderProps) {
  const { plugin, catalogEntry, name, version, description, status, connectSlot } = props;
  const { t } = useTranslation('settings');
  const { t: tApps } = useTranslation('apps');
  const taglineRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);

  useLayoutEffect(() => {
    const el = taglineRef.current;
    if (!el || expanded) return;
    const check = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [description, expanded]);

  const busy = props.pluginBusy || Boolean(connectSlot?.busy);
  const locked = !props.connected || busy;
  const copyableSource = copyablePluginSource(plugin, catalogEntry, connectSlot?.preview ?? null);
  const docsUrl = safeHttpsUrl(props.homepageUrl);

  const copySource = (text: string) => {
    const write = window.desktop?.agent
      ? window.desktop.agent.copy(text)
      : navigator.clipboard.writeText(text);
    void write.then(
      () => showToast({ kind: 'info', text: t('extensions.plugins.page.sourceCopied') }),
      (error: unknown) => showErrorToast(error),
    );
  };

  const lockedOpt = { disabled: locked };
  const connectionItems = compactEntries(
    (
      [
        ['reauth', RefreshCw, 'reauthenticate', props.onReauthenticate],
        ['sign-in', LogIn, 'signIn', props.onSignIn],
        ['disconnect', Unlink, 'disconnectAction', props.onDisconnect],
        ['creds', Settings2, 'editCredentials', props.onEditCredentials],
        ['withdraw', ShieldOff, 'withdrawApproval', props.onWithdrawApproval],
      ] as const
    ).map(([key, Icon, actionKey, onSelect]) =>
      optionalMenuEntry(
        key,
        <Icon />,
        t(`extensions.plugins.page.singleMcp.${actionKey}`),
        onSelect,
        lockedOpt,
      ),
    ),
  );

  const updateLabel = props.availableUpdateVersion
    ? t('extensions.plugins.page.updateToVersion', { version: props.availableUpdateVersion })
    : t('extensions.plugins.page.checkForUpdates');
  const infoItems = compactEntries([
    optionalMenuEntry(
      'server-details',
      <Server />,
      t('extensions.plugins.page.singleMcp.openServerDetails'),
      props.onOpenServerDetails,
    ),
    optionalMenuEntry(
      'app',
      <AppWindow />,
      t('extensions.plugins.page.appDetails'),
      plugin?.app ? props.onOpenApp : undefined,
    ),
    optionalMenuEntry(
      'update',
      <RefreshCw />,
      updateLabel,
      plugin?.updatable ? props.onUpdate : undefined,
      lockedOpt,
    ),
    optionalMenuEntry(
      'copy-source',
      <Copy />,
      t('extensions.plugins.page.copySource'),
      copyableSource ? () => copySource(copyableSource) : undefined,
    ),
    optionalMenuEntry(
      'official-docs',
      <ExternalLink />,
      t('extensions.plugins.page.officialDocs'),
      docsUrl ? () => openExternalUrl(docsUrl) : undefined,
    ),
  ]);

  const dangerItems = compactEntries([
    optionalMenuEntry(
      'remove',
      <Trash2 />,
      plugin?.app ? tApps('panel.delete') : t('extensions.plugins.uninstallMenu'),
      plugin && (plugin.removable || plugin.app) ? props.onDeleteOrUninstall : undefined,
      { disabled: locked || props.appDeleteBusy, destructive: true },
    ),
  ]);

  const sections = [connectionItems, infoItems, dangerItems].filter((items) => items.length > 0);
  const overflowMenu =
    sections.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label={t('extensions.more')}
            aria-label={t('extensions.moreActionsFor', { name })}
            tooltip={false}
          >
            <Ellipsis />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {sections.map((section, index) => (
            <Fragment key={section[0]?.key ?? index}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              {section.map((entry) => (
                <DropdownMenuItem
                  key={entry.key}
                  variant={entry.destructive ? 'destructive' : 'default'}
                  disabled={entry.disabled}
                  onSelect={entry.onSelect}
                >
                  {entry.icon}
                  {entry.label}
                </DropdownMenuItem>
              ))}
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  const showTrailing = Boolean(
    connectSlot?.headerActions || status || plugin?.toggleable || overflowMenu,
  );
  return (
    <header className="plugin-identity-header">
      <div className="plugin-identity-main">
        <PluginPageIcon plugin={plugin} catalogEntry={catalogEntry} name={name} />
        <div className="plugin-identity-copy">
          <div className="plugin-identity-title-row">
            <h1 className="plugin-identity-title" title={name}>
              {name}
            </h1>
            {version ? (
              <span className="plugin-identity-version font-mono">
                {t('extensions.plugins.page.versionLabel', { version })}
              </span>
            ) : null}
          </div>
          {description ? (
            <>
              <p
                ref={taglineRef}
                className="plugin-identity-tagline"
                data-clamped={expanded ? undefined : 'true'}
              >
                {description}
              </p>
              {clamped || expanded ? (
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="h-auto self-start px-0 text-muted-foreground"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((current) => !current)}
                >
                  {expanded ? t('extensions.descriptionLess') : t('extensions.descriptionMore')}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      {showTrailing ? (
        <div className="plugin-identity-trailing">
          {connectSlot?.headerActions ? (
            connectSlot.headerActions
          ) : (
            <>
              {status ? (
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 text-xs',
                    STATUS_TEXT_CLASS[status.tone],
                  )}
                >
                  <span className="extension-status-dot" data-tone={status.tone} aria-hidden />
                  {status.label}
                </span>
              ) : null}
              {plugin?.toggleable ? (
                <OpsRowSwitch
                  name={name}
                  enabled={plugin.enabled}
                  disabled={!props.connected || !plugin.enableable}
                  pending={busy}
                  onEnabledChange={props.onEnabledChange}
                />
              ) : null}
              {overflowMenu}
            </>
          )}
        </div>
      ) : null}
    </header>
  );
}
