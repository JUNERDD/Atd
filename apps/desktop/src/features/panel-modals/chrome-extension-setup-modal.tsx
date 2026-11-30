import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from '@atd/ui/components/item';
import { CHROME_EXTENSION, showChromeFolder } from '../computer/chrome-extension';
import { ChromeFolderPath } from '../computer/chrome-extension-folder';
import { ChromeExtensionsLink } from '../computer/chrome-extensions-link';
import { useComputerShellState } from '../computer/use-computer';
import { ChromeSetupArt } from './chrome-setup-art';
import { PanelModalSlide } from './panel-modal';

/**
 * One numbered setup step: its number on the first line, the one thing to do, and an optional
 * detail below it, such as the folder's path.
 */
function SetupStep({
  step,
  title,
  detail,
}: {
  step: number;
  title: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <Item asChild size="sm" className="panel-modal-perm-row">
      <li>
        <ItemMedia className="panel-modal-step">{step}</ItemMedia>
        <ItemContent className="min-w-0 flex-1">
          {/* Wraps instead of truncating, and does not clip: a link's hover underline sits below
              the title's line box. */}
          <ItemTitle className="overflow-visible whitespace-normal">{title}</ItemTitle>
          {detail}
        </ItemContent>
      </li>
    </Item>
  );
}

/**
 * Main-panel slide introducing Atd for Chrome once, when the shell keeps its extension folder and
 * no browser profile is paired yet: its art joins Atd and Chrome through the extension; the copy
 * says it is set up once and kept up to date, then lists the three steps of loading it unpacked
 * from that folder (whose path it shows) and connecting it, in the words Settings › Computer use
 * uses, `chrome://extensions` linking to that page in Chrome. Show folder in Finder keeps the
 * slide open beside Chrome; a failure goes to the error toast. The host completes the slide once
 * a profile is paired, and Not now dismisses it.
 */
export function ChromeExtensionSetupModal({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useTranslation('panel');
  const folder = useComputerShellState()?.chrome.extensionFolder;
  const installed = folder?.status === 'installed';

  return (
    <PanelModalSlide
      title={t('modals.chromeExtensionSetup.title')}
      description={t('modals.chromeExtensionSetup.description', CHROME_EXTENSION)}
      media={<ChromeSetupArt />}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onDismiss}>
            {t('modals.chromeExtensionSetup.later')}
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={!installed}
            onClick={() => void showChromeFolder()}
          >
            {t('modals.chromeExtensionSetup.showFolder')}
          </Button>
        </>
      }
    >
      <Card size="sm" className="panel-modal-group">
        <ItemGroup>
          <SetupStep
            step={1}
            title={
              <Trans
                t={t}
                i18nKey="modals.chromeExtensionSetup.extensions"
                components={{ page: <ChromeExtensionsLink /> }}
              />
            }
          />
          <SetupStep
            step={2}
            title={t('modals.chromeExtensionSetup.load')}
            detail={installed && folder.path && <ChromeFolderPath path={folder.path} />}
          />
          <SetupStep step={3} title={t('modals.chromeExtensionSetup.connect', CHROME_EXTENSION)} />
        </ItemGroup>
      </Card>
    </PanelModalSlide>
  );
}
