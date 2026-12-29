import { useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Globe, Puzzle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@atd/ui/components/collapsible';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Spinner } from '@atd/ui/components/spinner';
import type { ComputerChromeState, ComputerShellState } from '../../client/computer-contract';
import { showErrorToast } from '../../components/toast-store';
import { SettingsDisclosure } from '../settings/settings-disclosure';
import { CHROME_EXTENSION, openChromeExtensions } from './chrome-extension';
import { ChromeFolderButton, ChromeFolderPath } from './chrome-extension-folder';
import { computerBridge } from './use-computer';

function SetupStep({
  number,
  title,
  action,
  children,
}: {
  number: number;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="group/step flex min-w-0 gap-3">
      <div className="flex shrink-0 flex-col items-center gap-1.5" aria-hidden="true">
        <span className="mt-0.5 flex size-6 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums">
          {number}
        </span>
        <div className="mb-1 w-px flex-1 bg-border group-last/step:hidden" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1 pb-5 group-last/step:pb-0">
        <div className="flex min-h-7 w-full flex-col flex-wrap items-start justify-center gap-x-3 gap-y-1.5 @xs:flex-row @xs:items-center @xs:justify-between">
          <h3 className="font-medium">{title}</h3>
          {action}
        </div>
        {children}
      </div>
    </li>
  );
}

function LoadExtension({ folder }: { folder: ComputerChromeState['extensionFolder'] }) {
  const { t } = useTranslation('settings');
  const installed = folder.status === 'installed';
  return (
    <SetupStep
      number={2}
      title={t('computer.chrome.install.loadTitle')}
      action={installed && <ChromeFolderButton />}
    >
      {folder.status === 'preparing' ? (
        <output className="flex items-center gap-2 text-muted-foreground">
          <Spinner />
          {t('computer.chrome.install.loadPreparing')}
        </output>
      ) : (
        <p className="text-muted-foreground">
          {installed
            ? t('computer.chrome.install.loadFolder')
            : t('computer.chrome.install.load', CHROME_EXTENSION)}
        </p>
      )}
      {installed && folder.path && (
        <Collapsible className="w-full">
          <CollapsibleTrigger asChild>
            <SettingsDisclosure>{t('computer.chrome.install.path')}</SettingsDisclosure>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1">
            <ChromeFolderPath path={folder.path} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </SetupStep>
  );
}

function SetupSteps({ folder }: { folder: ComputerChromeState['extensionFolder'] }) {
  const { t } = useTranslation('settings');
  return (
    <ol className="@container flex flex-col">
      <SetupStep
        number={1}
        title={t('computer.chrome.install.developer')}
        action={
          <Button type="button" size="sm" onClick={() => void openChromeExtensions()}>
            <Globe data-icon="inline-start" />
            {t('computer.chrome.install.open')}
          </Button>
        }
      >
        <span className="font-mono text-xs text-muted-foreground select-text">
          chrome://extensions
        </span>
      </SetupStep>
      <LoadExtension folder={folder} />
      <SetupStep number={3} title={t('computer.chrome.install.pair')}>
        <p className="text-muted-foreground">
          {t('computer.chrome.install.connect', CHROME_EXTENSION)}
        </p>
      </SetupStep>
    </ol>
  );
}

function RefreshChrome({ retry }: { retry: boolean }) {
  const { t } = useTranslation('settings');
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    const bridge = computerBridge();
    if (!bridge || refreshing) return;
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
    <Button
      type="button"
      variant={retry ? 'default' : 'ghost'}
      size={retry ? 'default' : 'sm'}
      disabled={refreshing}
      aria-busy={refreshing || undefined}
      onClick={() => void refresh()}
    >
      {refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
      {t('computer.chrome.refresh')}
    </Button>
  );
}

/** A connection is confirmed by the shell, never inferred from launching an external app. */
function GuideContent({ chrome }: { chrome: ComputerChromeState }) {
  const { t } = useTranslation('settings');
  const [known] = useState(() => new Set(chrome.connections.map((item) => item.installationId)));
  const paired = chrome.connections.find(
    (item) => item.connected && !known.has(item.installationId),
  );
  const manifest = chrome.hostManifest;
  const folderFailed = chrome.extensionFolder.status === 'failed';
  const blocked = manifest !== 'installed' || folderFailed;
  const browsers = chrome.browsers.join(', ');

  return (
    <>
      <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
        <div className="panel-dialog-body">
          {paired ? (
            <output className="flex flex-col items-center gap-2 py-4 text-center">
              <CircleCheck className="size-9 text-status-green" />
              <span className="text-base font-medium">{t('computer.chrome.connected')}</span>
              <span className="text-muted-foreground">{paired.label}</span>
            </output>
          ) : blocked ? (
            <div role="alert" className="flex items-start gap-3">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-status-amber" />
              <div className="flex min-w-0 flex-col gap-1">
                <h3 className="font-medium">
                  {manifest !== 'installed'
                    ? t(`computer.chrome.manifest.${manifest}.title`)
                    : t('computer.chrome.folderFailed')}
                </h3>
                <p className="text-muted-foreground">
                  {manifest !== 'installed'
                    ? t(`computer.chrome.manifest.${manifest}.description`)
                    : t('computer.chrome.install.loadFailed')}
                </p>
              </div>
            </div>
          ) : (
            <SetupSteps folder={chrome.extensionFolder} />
          )}
        </div>
      </ScrollArea>
      <DialogFooter className="items-center border-t pt-4">
        {paired ? (
          <DialogClose asChild>
            <Button type="button">{t('computer.chrome.install.done')}</Button>
          </DialogClose>
        ) : (
          <>
            {!blocked && (
              <output className="flex min-w-0 flex-1 items-start gap-2">
                <CircleCheck className="mt-0.5 size-4 shrink-0 text-status-green" />
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">
                    {t('computer.chrome.manifest.installed.title')}
                  </span>
                  <span
                    className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground"
                    title={browsers ? t('computer.chrome.browsers', { browsers }) : undefined}
                  >
                    {browsers || t('computer.chrome.manifest.installed.description')}
                  </span>
                </span>
              </output>
            )}
            <RefreshChrome retry={blocked} />
          </>
        )}
      </DialogFooter>
    </>
  );
}

export function ComputerChromeGuide({ shell }: { shell: ComputerShellState | null }) {
  const { t } = useTranslation('settings');
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          {t('computer.chrome.guide')}
        </Button>
      </DialogTrigger>
      <DialogContent className="panel-dialog" aria-describedby={undefined}>
        <DialogHeader className="flex-row items-center gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
            <Puzzle className="size-5" aria-hidden="true" />
          </div>
          <DialogTitle className="leading-snug whitespace-normal">
            {t('computer.chrome.install.title')}
          </DialogTitle>
        </DialogHeader>
        {shell?.chrome ? (
          <GuideContent chrome={shell.chrome} />
        ) : (
          <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
            <div className="panel-dialog-body">
              <SetupSteps folder={{ status: 'preparing' }} />
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  );
}
