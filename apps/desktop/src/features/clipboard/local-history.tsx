import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@atd/ui/components/alert-dialog';
import { Button } from '@atd/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@atd/ui/components/popover';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import type { CallResult } from '../../native-bridge/client';
import type { useClipboardPrivacy } from './use-clipboard-state';

export function HistoryStorage({ usage }: { usage: CallResult<'clips.preferences'> | undefined }) {
  const { t, i18n } = useTranslation('clipboard');
  return (
    <>
      {usage &&
        t('itemLimitHint', {
          saved: usage.itemCount.toLocaleString(i18n.language),
          pinned: usage.pinnedCount.toLocaleString(i18n.language),
          size: (usage.usedBytes / 1024 / 1024).toLocaleString(i18n.language, {
            maximumFractionDigits: 2,
          }),
        })}{' '}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto px-0 text-inherit underline"
            aria-label={t('storageInfo')}
          >
            {t('details')}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          aria-label={t('storageInfo')}
          className="w-80 max-w-[90vw] gap-2"
        >
          <strong className="font-medium">{t('storageInfo')}</strong>
          <ScrollArea className="min-h-0" viewportClassName="max-h-[50dvh]" scrollShadow>
            <div className="flex flex-col gap-2">
              <p>{t('storageRules')}</p>
              <p>{t('sensitive')}</p>
              <p>{t('modelPrivacy')}</p>
            </div>
          </ScrollArea>
        </PopoverContent>
      </Popover>
    </>
  );
}

export function ClearHistory({
  actions,
  disabled,
}: {
  actions: ReturnType<typeof useClipboardPrivacy>;
  disabled: boolean;
}) {
  const { t } = useTranslation('clipboard');
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="destructive" disabled={actions.busy || disabled}>
          {t('clear')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="whitespace-normal">{t('confirm')}</AlertDialogTitle>
          <AlertDialogDescription>{t('clearHint')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={actions.busy || disabled}
            onClick={actions.clear}
          >
            {t('clearAll')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
