import { Fragment } from 'react';
import { previewOptions, useClipboardPrivacy } from './use-clipboard-state';
import { ClearHistory, HistoryStorage } from './local-history';
import { ClipboardActionError, ClipboardIssue } from './clipboard-issue';
import { HistoryLimit } from './history-limit';
import { useTranslation } from 'react-i18next';
import { Button } from '@atd/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@atd/ui/components/dialog';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { Switch } from '@atd/ui/components/switch';
import { ShieldCheck, X } from 'lucide-react';
import { IconButton } from '../../components/icon-button';
import { Picker } from './shared';
import { clipboard, type HistoryState } from './records';

export function Privacy({
  state,
  close,
  refresh,
  accessibility,
}: {
  state: HistoryState;
  close: () => void;
  refresh: () => Promise<void>;
  accessibility: boolean;
}) {
  const { t } = useTranslation('clipboard');
  const actions = useClipboardPrivacy(clipboard(), refresh);
  const { busy, failed, configure, exclude, grant } = actions;
  const { enabled, excluded } = state;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="clip-privacy flex flex-col gap-3 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4" />
            {t('privacy')}
          </DialogTitle>
          <DialogDescription className="whitespace-normal">
            {!enabled && state.itemCount ? t('pausedHint') : t('notice')}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea type="hover" scrollHideDelay={0} className="min-h-0" scrollShadow>
          <fieldset className="prefs" disabled={busy}>
            <label htmlFor="save">
              {t('record')}
              <Switch
                id="save"
                checked={enabled}
                onCheckedChange={(on) => configure({ enabled: on })}
              />
            </label>
            {(state.storageError || state.denied) && (
              <ClipboardIssue
                issue={state.storageError ? 'storage' : 'denied'}
                compact
                bridge={clipboard()}
                refresh={refresh}
              />
            )}
            <div>
              {t('cleanup')}
              <HistoryLimit usage={state} disabled={busy || state.storageError} actions={actions} />
            </div>
            {previewOptions(state, configure).map(({ id, title, hint, value, choices, change }) => (
              <Fragment key={id}>
                <div>
                  {t(title)}
                  <Picker
                    name={t(title)}
                    value={value}
                    choices={choices}
                    label={(mode) => t(`previewChoice.${mode}`)}
                    change={change}
                  />
                </div>
                <p className="text-xs text-muted-foreground">{t(hint)}</p>
              </Fragment>
            ))}
            <div>
              {t('excluded')}
              <Button
                size="sm"
                variant="secondary"
                disabled={excluded.length >= 100}
                onClick={exclude}
              >
                {t('chooseApps')}
              </Button>
            </div>
            {excluded.map((app) => (
              <div key={app.bundleId}>
                <span className="min-w-0 flex-1 truncate" title={app.bundleId}>
                  {app.name}
                </span>
                <IconButton
                  size="icon-xs"
                  label={t('removeApp', { name: app.name })}
                  onClick={() => configure({ removeExcluded: app.bundleId })}
                >
                  <X />
                </IconButton>
              </div>
            ))}
            {!accessibility && (
              <div>
                {t('accessibility')}
                <Button variant="secondary" size="sm" onClick={grant}>
                  {t('grant')}
                </Button>
              </div>
            )}
            <div>
              <ClearHistory actions={actions} disabled={!state.itemCount && !state.storageError} />
            </div>
            {failed && !state.storageError && <ClipboardActionError />}
            <p className="text-xs text-muted-foreground">
              <HistoryStorage usage={state} />
            </p>
          </fieldset>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
