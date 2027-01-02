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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@atd/ui/components/dialog';
import { Button } from '@atd/ui/components/button';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@atd/ui/components/select';
import { CLIPBOARD_ITEM_LIMITS, CLIPBOARD_SPACE_MIB } from '../../native-bridge/clipboard-calls';
import type { CallResult } from '../../native-bridge/client';
import type { useClipboardPrivacy } from './use-clipboard-state';

type Preferences = CallResult<'clips.preferences'>;
const mib = 1024 * 1024;
function spaceLabel(amount: number) {
  return amount >= 1024 ? `${amount / 1024} GiB` : `${amount} MiB`;
}

export function HistoryLimit({
  usage,
  disabled,
  actions,
}: {
  usage: Preferences | undefined;
  disabled: boolean;
  actions: ReturnType<typeof useClipboardPrivacy>;
}) {
  const { t, i18n } = useTranslation('clipboard');
  const [open, setOpen] = useState(false);
  const { pending, configure, cancel } = actions;
  const rules = [
    {
      key: 'days',
      title: t('retention'),
      values: [0, 1, 3, 7, 14, 30, 90, 180, 365],
      min: 0,
      label: (value: number) => t('days', { count: value }),
    },
    {
      key: 'maxItems',
      title: t('itemLimit'),
      values: CLIPBOARD_ITEM_LIMITS,
      min: usage?.pinnedCount ?? 0,
      label: (value: number) =>
        t('itemLimitValue', { amount: value.toLocaleString(i18n.language) }),
    },
    {
      key: 'maxMiB',
      title: t('spaceLimit'),
      values: CLIPBOARD_SPACE_MIB,
      min: (usage?.pinnedBytes ?? 0) / mib,
      label: spaceLabel,
    },
  ] as const;
  const summary =
    usage &&
    rules
      .filter((rule) => usage[rule.key] > 0)
      .map((rule) => rule.label(usage[rule.key]))
      .join(' · ');
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel();
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-w-full"
          disabled={disabled || !usage}
          aria-label={[t('cleanup'), summary || t('disabled')].join(', ')}
        >
          <span className="truncate">{summary || t('disabled')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-3">
        <DialogHeader>
          <DialogTitle>{t('cleanup')}</DialogTitle>
          <DialogDescription>{t('retentionHint')}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="min-h-0" scrollShadow>
          {usage &&
            rules.map(({ key, title, values, min, label }) => (
              <div key={key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-sm">{title}</span>
                <Select
                  value={String(usage[key])}
                  disabled={disabled}
                  onValueChange={(value) => {
                    const limit = values.find((n) => String(n) === value);
                    if (
                      limit !== undefined &&
                      limit !== usage[key] &&
                      (limit === 0 || limit >= min)
                    )
                      configure({ [key]: limit });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={title}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {values.map((value) => (
                      <SelectItem
                        key={value}
                        value={String(value)}
                        disabled={value > 0 && value < min}
                      >
                        {value === 0 ? t('unlimited') : label(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          <p className="text-xs text-muted-foreground">{t('spaceHint')}</p>
          {rules.some(({ values, min }) => values.some((n) => n > 0 && n < min)) && (
            <p className="mt-2 text-xs text-muted-foreground">{t('pinsExceedLimit')}</p>
          )}
          {actions.failed && (
            <p role="alert" className="text-sm text-destructive">
              {t('failed')}
            </p>
          )}
        </ScrollArea>
        {pending && (
          <AlertDialog
            open
            onOpenChange={(next) => {
              if (!next) cancel();
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('reduceLimit')}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t('reduceHint', { count: pending.confirmRemoval })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={disabled}
                  onClick={() => configure(pending)}
                >
                  {t('applyLimit')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </DialogContent>
    </Dialog>
  );
}
