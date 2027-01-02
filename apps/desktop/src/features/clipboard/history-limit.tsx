import { useState } from 'react';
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
} from '@atd/ui/components/alert-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@atd/ui/components/select';
import { CLIPBOARD_ITEM_LIMITS } from '../../native-bridge/clipboard-calls';
import type { CallParams } from '../../native-bridge/client';

import type { Capacity } from './use-clipboard-state';

export function HistoryLimit({
  usage,
  disabled,
  configure,
}: {
  usage: Capacity | undefined;
  disabled: boolean;
  configure: (change: CallParams<'clips.configure'>) => void;
}) {
  const { t, i18n } = useTranslation('clipboard');
  const [pending, setPending] = useState<number>();
  const label = (amount: number) =>
    amount === 0
      ? t('noItemLimit')
      : t('itemLimitValue', { amount: amount.toLocaleString(i18n.language) });
  const blocked = (amount: number) => !usage || (amount > 0 && amount < usage.pinnedCount);
  function change(value: string) {
    const maxItems = CLIPBOARD_ITEM_LIMITS.find((limit) => String(limit) === value);
    if (!usage || maxItems === undefined || blocked(maxItems) || maxItems === usage.maxItems)
      return;
    if (maxItems > 0 && maxItems < usage.itemCount) setPending(maxItems);
    else configure({ maxItems });
  }
  return (
    <>
      <Select
        value={usage ? String(usage.maxItems) : ''}
        disabled={disabled || !usage}
        onValueChange={change}
      >
        <SelectTrigger size="sm" aria-label={t('itemLimit')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CLIPBOARD_ITEM_LIMITS.map((limit) => (
            <SelectItem key={limit} value={String(limit)} disabled={blocked(limit)}>
              {label(limit)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {pending !== undefined && usage && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setPending(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('reduceLimit', { limit: label(pending) })}</AlertDialogTitle>
              <AlertDialogDescription>
                {blocked(pending)
                  ? t('pinsExceedLimit')
                  : t('reduceHint', { count: Math.max(0, usage.itemCount - pending) })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={disabled || blocked(pending)}
                onClick={() => configure({ maxItems: pending, confirmReduction: true })}
              >
                {t('applyLimit')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
