import { Globe, MoreHorizontal, Unplug } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { Badge } from '@atd/ui/components/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@atd/ui/components/dropdown-menu';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import type { ComputerChromeConnection, ComputerChromeState } from '../../client/computer-contract';
import { IconButton } from '../../components/icon-button';
import { ItemContextMenu, ItemMenuItem } from '../../components/item-menu';
import { CHROME_EXTENSION } from './chrome-extension';
import { ChromeFolderButton, ChromeFolderPath } from './chrome-extension-folder';
import { ChromeExtensionsLink } from './chrome-extensions-link';

/**
 * One paired Chrome profile, in the anatomy of a target row: the browser icon, the profile's label
 * with Connected while its extension holds a connection, then the browser and email where the
 * label does not already say them, how many sites the person allowed from the extension, and when
 * it was last connected while it is not; More in a fixed place. More (and a right-click on the
 * row) holds Disconnect. A profile whose extension was loaded from another folder than the one the
 * shell keeps (`outdated`) cannot update itself: the row says how to replace it, under its text so
 * More keeps its place, with the folder's path and Show in Finder while the folder is installed.
 */
export function ComputerChromeRow({
  connection,
  folder,
  disabled,
  onDisconnect,
}: {
  connection: ComputerChromeConnection;
  /** The extension folder the shell keeps; null before the shell's first report. */
  folder: ComputerChromeState['extensionFolder'] | null;
  /** Nothing can change: no service connection. */
  disabled: boolean;
  onDisconnect: (connection: ComputerChromeConnection) => void;
}) {
  const { t, i18n } = useTranslation('settings');
  const { label, email, browser, connected, sites, outdated } = connection;
  const lastSeen = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(connection.lastSeenAt));
  const description = [
    browser === label ? null : browser,
    email && email !== label ? email : null,
    sites ? t('computer.chrome.sites', { count: sites }) : t('computer.chrome.noSites'),
    connected ? null : t('computer.chrome.lastSeen', { time: lastSeen }),
  ]
    .filter(Boolean)
    .join(' · ');
  const menu = (
    <ItemMenuItem
      variant="destructive"
      disabled={disabled}
      onSelect={() => onDisconnect(connection)}
    >
      <Unplug />
      {t('computer.chrome.disconnect')}
    </ItemMenuItem>
  );
  return (
    <ItemContextMenu menu={menu}>
      <Item asChild size="sm" className="settings-card-row">
        <li>
          <ItemMedia variant="icon">
            <Globe />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="flex items-center gap-2">
              <span className="truncate" title={label}>
                {label}
              </span>
              {connected && <Badge variant="secondary">{t('computer.chrome.connected')}</Badge>}
            </ItemTitle>
            <ItemDescription className="truncate" title={description}>
              {description}
            </ItemDescription>
            {outdated && (
              <div className="flex flex-col items-start gap-2">
                <ItemDescription className="overflow-visible whitespace-normal">
                  {/* The span keeps the link from being a direct child, which ItemDescription
                      styles as its own (always underlined, primary on hover); the note does not
                      clip, since the link's hover underline sits below its line box. */}
                  <span>
                    <Trans
                      t={t}
                      i18nKey="computer.chrome.outdated"
                      values={CHROME_EXTENSION}
                      components={{ page: <ChromeExtensionsLink /> }}
                    />
                  </span>
                </ItemDescription>
                {folder?.status === 'installed' && (
                  <>
                    {folder.path && <ChromeFolderPath path={folder.path} />}
                    <ChromeFolderButton />
                  </>
                )}
              </div>
            )}
          </ItemContent>
          <ItemActions className="shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  label={t('computer.targets.more')}
                  aria-label={t('computer.targets.moreFor', { name: label })}
                  tooltip={false}
                >
                  <MoreHorizontal />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
            </DropdownMenu>
          </ItemActions>
        </li>
      </Item>
    </ItemContextMenu>
  );
}
