import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { COMPUTER_BROWSER_ADDON } from '@atd/agent-contracts';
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
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '@atd/ui/components/item';
import type { ComputerChromeConnection, ComputerShellState } from '../../client/computer-contract';
import { showErrorToast } from '../../components/toast-store';
import { AddonCard, AddonCardGroup } from '../addons/addon-card';
import { CHROME_EXTENSION } from './chrome-extension';
import { ComputerChromeGuide } from './computer-chrome-guide';
import { ComputerChromeRow } from './computer-chrome-row';
import { computerBridge } from './use-computer';

/** Both browsers use the engine. Pairing and disconnecting profiles are separate from installing it. */
export function ComputerBrowserCard({
  shell,
  offline,
}: {
  shell: ComputerShellState | null;
  offline: boolean;
}) {
  const { t } = useTranslation('settings');
  const { t: addon } = useTranslation('addons');
  const chrome = shell?.chrome;
  const [disconnecting, setDisconnecting] = useState<ComputerChromeConnection | null>(null);
  const [shown, setShown] = useState(disconnecting);
  if (disconnecting && disconnecting !== shown) setShown(disconnecting);
  const issue =
    chrome && chrome.hostManifest !== 'installed'
      ? t(`computer.chrome.manifest.${chrome.hostManifest}.title`)
      : chrome?.extensionFolder.status === 'failed'
        ? t('computer.chrome.folderFailed')
        : null;

  async function disconnect(connection: ComputerChromeConnection) {
    try {
      await computerBridge()?.disconnectChrome(connection.installationId);
    } catch (reason) {
      showErrorToast(reason);
    }
  }

  return (
    <>
      <AddonCardGroup label={t('computer.groups.engines')}>
        <AddonCard
          id={COMPUTER_BROWSER_ADDON}
          title={addon('computer.browser.title')}
          description={addon('computer.browser.description')}
          compact
          anchor="computer-engines"
        />
        <Item asChild size="sm" className="settings-card-row">
          <li data-settings-anchor="computer-chrome">
            <ItemContent className="min-w-[min(140px,100%)]">
              <ItemTitle className="whitespace-normal">{t('computer.chrome.title')}</ItemTitle>
              {issue ? (
                <output className="text-sm">{issue}</output>
              ) : (
                !chrome?.connections.length && (
                  <ItemDescription className="whitespace-normal">
                    {t('computer.chrome.description')}
                  </ItemDescription>
                )
              )}
            </ItemContent>
            <ItemActions className="ml-auto">
              <ComputerChromeGuide shell={shell} />
            </ItemActions>
          </li>
        </Item>
        {chrome?.connections.map((connection) => (
          <ComputerChromeRow
            key={connection.installationId}
            connection={connection}
            folder={chrome.extensionFolder}
            disabled={offline}
            onDisconnect={setDisconnecting}
          />
        ))}
      </AddonCardGroup>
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
    </>
  );
}
