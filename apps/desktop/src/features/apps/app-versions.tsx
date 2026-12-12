import { useRef, useState } from 'react';
import { History, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@atd/ui/components/dialog';
import { ItemGroup } from '@atd/ui/components/item';
import { LoadingPlaceholder, TextPlaceholder } from '../../components/loading-placeholder';
import { AppDetailStatusRow } from './app-detail-group';
import { AppIcon } from './app-icon';
import { AppVersionBrowser } from './app-version-preview';
import type { AppIntent } from './use-app-intent';
import { useAppVersions } from './use-apps';
import './app-versions.css';

function focusCancel(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}

/** Opens the app's version history from its header actions. */
export function AppVersionHistory({
  appId,
  appName,
  revision,
  current,
  busy,
  pending,
  onRevert,
}: {
  appId: string;
  appName: string;
  revision: number;
  current: number;
  busy: boolean;
  pending: AppIntent | null;
  onRevert: (version: number) => void;
}) {
  const { t } = useTranslation('apps');
  const { t: tCommon } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<{ version: number; current: number } | null>(null);
  const [revertVersion, setRevertVersion] = useState<number | null>(null);
  // Read alongside app details so opening the dialog does not start a history request.
  const { versions, error, retry } = useAppVersions(appId);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const selected =
    versions?.find(
      (version) => version.n === (selection?.current === current ? selection.version : current),
    ) ??
    versions?.find((version) => version.n === current) ??
    versions?.[0];
  const multiple = (versions?.length ?? 0) > 1;
  const reverting = selected !== undefined && pending === `revert:${selected.n}`;
  const canRevert =
    !busy && revertVersion !== current && versions?.some((version) => version.n === revertVersion);
  const confirming = revertVersion !== null;

  function showHistory() {
    setRevertVersion(null);
    titleRef.current?.focus({ preventScroll: true });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSelection(null);
          setRevertVersion(null);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="ghost">
          <History data-icon="inline-start" aria-hidden="true" />
          {t('card.history')}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="panel-dialog app-version-dialog"
        data-multiple={multiple || undefined}
        showCloseButton={false}
        overlayClassName="supports-backdrop-filter:backdrop-blur-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="app-version-dialog-header">
          <AppIcon appId={appId} revision={revision} />
          <div className="min-w-0">
            <DialogTitle ref={titleRef} tabIndex={-1} className="app-version-dialog-title">
              {confirming
                ? t('confirm.revertTitle', { version: revertVersion })
                : t('card.history')}
            </DialogTitle>
            {confirming ? (
              <p className="mt-1 wrap-anywhere text-muted-foreground">{appName}</p>
            ) : (
              <DialogDescription className="mt-1 wrap-anywhere whitespace-normal">
                {appName}
              </DialogDescription>
            )}
          </div>
          {!confirming && (
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={tCommon('close')}>
                <X aria-hidden="true" />
              </Button>
            </DialogClose>
          )}
        </DialogHeader>
        {confirming ? (
          <>
            <DialogDescription className="app-version-confirmation whitespace-normal">
              {t('confirm.revertDescription', { version: revertVersion })}
            </DialogDescription>
            <DialogFooter>
              <Button ref={focusCancel} type="button" variant="outline" onClick={showHistory}>
                {t('confirm.cancel')}
              </Button>
              <Button
                type="button"
                disabled={!canRevert}
                onClick={() => {
                  onRevert(revertVersion);
                  showHistory();
                }}
              >
                {t('confirm.revertAction')}
              </Button>
            </DialogFooter>
          </>
        ) : selected && versions ? (
          <AppVersionBrowser
            versions={versions}
            selected={selected}
            current={current}
            busy={busy}
            reverting={reverting}
            onSelect={(version) => setSelection({ version, current })}
            onRevert={setRevertVersion}
          />
        ) : versions ? (
          <p className="app-version-confirmation text-muted-foreground">
            {t('detail.versions.empty')}
          </p>
        ) : error !== null ? (
          <ItemGroup>
            <AppDetailStatusRow error={error} onRetry={retry} />
          </ItemGroup>
        ) : (
          <LoadingPlaceholder
            label={t('detail.versions.loading')}
            className="app-version-placeholder"
          >
            <TextPlaceholder size="title" width="third" />
            <TextPlaceholder size="xs" width="half" />
            <TextPlaceholder width="fourFifths" />
            <TextPlaceholder width="twoThirds" />
          </LoadingPlaceholder>
        )}
      </DialogContent>
    </Dialog>
  );
}
