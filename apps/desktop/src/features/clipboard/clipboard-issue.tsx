import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, ShieldAlert } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@atd/ui/components/alert';
import { Button } from '@atd/ui/components/button';
import { Spinner } from '@atd/ui/components/spinner';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@atd/ui/components/empty';
import type { ClipboardControls } from '../../client/contract';

/** Preserve a usable snapshot while a later update fails. Only an unavailable history
 * takes over the entire content area. */
export function ClipboardIssue({
  issue,
  compact,
  bridge,
  refresh,
  privacy,
}: {
  issue: 'read' | 'storage' | 'denied';
  compact: boolean;
  bridge: Pick<ClipboardControls<unknown>, 'retry'>;
  refresh: () => Promise<void>;
  privacy?: () => void;
}) {
  const { t } = useTranslation('clipboard');
  const [busy, setBusy] = useState(false);
  const permission = issue === 'denied';
  const Icon = permission ? ShieldAlert : CircleAlert;
  const title = t(`${issue}Title`);
  const description = permission ? t('denied') : t(`${issue}Hint`);
  async function retry() {
    if (busy) return;
    setBusy(true);
    try {
      // Refresh even if recovery failed. The shell reports the current failure separately.
      if (issue === 'storage') await bridge.retry().catch(() => undefined);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const action =
    permission && !privacy ? null : (
      <Button
        type="button"
        variant="outline"
        size={compact ? 'sm' : 'default'}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        onClick={permission ? privacy : () => void retry()}
      >
        {busy && <Spinner data-icon="inline-start" />}
        {permission ? t('privacy') : t('reload')}
      </Button>
    );
  if (compact) {
    return (
      <Alert variant={permission ? 'default' : 'destructive'}>
        <Icon aria-hidden="true" />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
        {action && <AlertAction>{action}</AlertAction>}
      </Alert>
    );
  }
  return (
    <Empty className="pb-24" role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-base">{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

export function ClipboardActionError() {
  const { t } = useTranslation('clipboard');
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertDescription>{t('failed')}</AlertDescription>
    </Alert>
  );
}
