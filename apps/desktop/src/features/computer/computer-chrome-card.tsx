import { useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleOff, FolderInput, Puzzle, RefreshCw } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@atd/ui/components/alert-dialog';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import {
  Item,
  ItemContent,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@atd/ui/components/item';
import { Spinner } from '@atd/ui/components/spinner';
import type {
  ComputerChromeConnection,
  ComputerChromeState,
  ComputerShellState,
} from '../../client/computer-contract';
import { showErrorToast } from '../../components/toast-store';
import { CHROME_EXTENSION } from './chrome-extension';
import { ChromeFolderButton, ChromeFolderPath } from './chrome-extension-folder';
import { ChromeExtensionsLink } from './chrome-extensions-link';
import { ComputerChromeRow } from './computer-chrome-row';
import { StatusRow } from './computer-status-card';
import { computerBridge } from './use-computer';

type HostManifest = ComputerChromeState['hostManifest'];
type ExtensionFolder = ComputerChromeState['extensionFolder'];

const MANIFEST_ICONS: Record<HostManifest, ReactNode> = {
  installed: <CircleCheck />,
  chromeMissing: <CircleOff />,
  blockedLocation: <FolderInput />,
  failed: <CircleAlert />,
};

/**
 * One install step: its number in a badge that shares the row icon's left edge, so the step's
 * words share the title's, and below them anything the step needs, such as the folder.
 */
function InstallStep({
  step,
  children,
  detail,
}: {
  step: number;
  children: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <li className="flex gap-2.5">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-foreground tabular-nums">
        {step}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <span>{children}</span>
        {detail}
      </div>
    </li>
  );
}

/**
 * The Load unpacked step in the words of the extension folder's state: once the shell keeps the
 * folder, its path and Show in Finder; while it copies the folder, or after the copy failed (which
 * Refresh retries), what it is doing; and for a build that carries no extension, the checkout's
 * build folder the developer loads. Before the shell's first report the folder reads as being
 * prepared, which that report settles.
 */
function LoadStep({ folder }: { folder: ExtensionFolder | null }) {
  const { t } = useTranslation('settings');
  switch (folder?.status ?? 'preparing') {
    case 'installed':
      return (
        <InstallStep
          step={2}
          detail={
            <>
              {folder?.path && <ChromeFolderPath path={folder.path} />}
              <ChromeFolderButton />
            </>
          }
        >
          {t('computer.chrome.install.loadFolder', CHROME_EXTENSION)}
        </InstallStep>
      );
    case 'preparing':
      return (
        <InstallStep step={2}>
          {t('computer.chrome.install.loadPreparing', CHROME_EXTENSION)}
        </InstallStep>
      );
    case 'failed':
      return (
        <InstallStep step={2}>
          {t('computer.chrome.install.loadFailed', CHROME_EXTENSION)}
        </InstallStep>
      );
    case 'unbundled':
      return (
        <InstallStep step={2}>{t('computer.chrome.install.load', CHROME_EXTENSION)}</InstallStep>
      );
  }
}

/**
 * No Chrome profile is paired yet: how to install the extension unpacked and connect it, in the
 * order the person does it. The steps take the row's full width below its title, which keeps them
 * readable in a narrow window.
 */
function ChromeInstallRow({ folder }: { folder: ExtensionFolder | null }) {
  const { t } = useTranslation('settings');
  return (
    <Item asChild size="sm" className="settings-card-row">
      <li>
        <ItemMedia variant="icon">
          <Puzzle />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="whitespace-normal">{t('computer.chrome.install.title')}</ItemTitle>
        </ItemContent>
        <ItemFooter>
          <ol className="flex min-w-0 flex-1 flex-col gap-2.5 text-sm text-muted-foreground">
            <InstallStep step={1}>
              <Trans
                t={t}
                i18nKey="computer.chrome.install.extensions"
                components={{ page: <ChromeExtensionsLink /> }}
              />
            </InstallStep>
            <LoadStep folder={folder} />
            <InstallStep step={3}>
              {t('computer.chrome.install.connect', CHROME_EXTENSION)}
            </InstallStep>
          </ol>
        </ItemFooter>
      </li>
    </Item>
  );
}

/**
 * Settings › Computer use › Atd for Chrome: whether Chromium browsers can reach this app (the host
 * manifest the shell installs at launch and on demand) and the discovered browsers (Refresh also
 * prepares the extension folder again); then one row per paired browser profile, or, before the
 * first, the three steps that load the extension from the folder the shell keeps and connect it.
 * Each line says one thing: once a profile is paired, the ready row says how to add another
 * instead of only that browsers can reach Atd. Pairing starts in the extension and is confirmed in the shell's own
 * dialog, so this page only disconnects: after a confirmation, since it also removes the sites
 * allowed from that profile. Before the shell's first report the card shows only the install steps.
 */
export function ComputerChromeCard({
  shell,
  offline,
}: {
  shell: ComputerShellState | null;
  /** No service connection: disconnecting, which removes site bindings, cannot run. */
  offline: boolean;
}) {
  const { t } = useTranslation('settings');
  const [disconnecting, setDisconnecting] = useState<ComputerChromeConnection | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // The dialog keeps naming the profile while it closes.
  const [shown, setShown] = useState(disconnecting);
  if (disconnecting && disconnecting !== shown) setShown(disconnecting);
  const chrome = shell?.chrome ?? null;
  const connections = chrome?.connections ?? [];

  async function disconnect(connection: ComputerChromeConnection) {
    try {
      await computerBridge()?.disconnectChrome(connection.installationId);
    } catch (reason) {
      showErrorToast(reason);
    }
  }

  async function refresh() {
    if (refreshing) return;
    const bridge = computerBridge();
    if (!bridge) return;
    setRefreshing(true);
    try {
      await bridge.refreshChrome();
    } catch (reason) {
      showErrorToast(reason);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div data-settings-anchor="computer-chrome">
      <Card size="sm" className="settings-card">
        <ItemGroup aria-labelledby="settings-computer-chrome">
          {chrome && (
            <StatusRow
              icon={MANIFEST_ICONS[chrome.hostManifest]}
              title={t(`computer.chrome.manifest.${chrome.hostManifest}.title`)}
              description={
                chrome.hostManifest === 'installed' && connections.length > 0
                  ? t('computer.chrome.addProfile', CHROME_EXTENSION)
                  : t(`computer.chrome.manifest.${chrome.hostManifest}.description`)
              }
              detail={
                chrome.browsers.length > 0
                  ? t('computer.chrome.browsers', { browsers: chrome.browsers.join(', ') })
                  : undefined
              }
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={refreshing}
                  aria-busy={refreshing || undefined}
                  onClick={() => void refresh()}
                >
                  {refreshing ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <RefreshCw data-icon="inline-start" />
                  )}
                  {t('computer.chrome.refresh')}
                </Button>
              }
            />
          )}
          {connections.length ? (
            connections.map((connection) => (
              <ComputerChromeRow
                key={connection.installationId}
                connection={connection}
                folder={chrome?.extensionFolder ?? null}
                disabled={offline}
                onDisconnect={setDisconnecting}
              />
            ))
          ) : (
            <ChromeInstallRow folder={chrome?.extensionFolder ?? null} />
          )}
        </ItemGroup>
      </Card>
      <AlertDialog
        open={Boolean(disconnecting)}
        onOpenChange={(open) => {
          if (!open) setDisconnecting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('computer.chrome.disconnectTitle', { name: shown?.label ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('computer.chrome.disconnectDescription', CHROME_EXTENSION)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('computer.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (disconnecting) void disconnect(disconnecting);
              }}
            >
              {t('computer.chrome.disconnect')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
