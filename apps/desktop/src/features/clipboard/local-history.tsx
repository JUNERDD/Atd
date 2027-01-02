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
import type { useClipboardPrivacy } from './use-clipboard-state';

export function HistoryStorage() {
  const { t } = useTranslation('clipboard');
  return (
    <>
      {t('limits')}{' '}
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
        <PopoverContent side="top" aria-label={t('storageInfo')} className="w-80 gap-2">
          <strong className="font-medium">{t('storageInfo')}</strong>
          <p>{t('storageRules')}</p>
          <p>{t('sensitive')}</p>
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
