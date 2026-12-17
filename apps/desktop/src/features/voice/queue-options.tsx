import { Button } from '@atd/ui/components/button';
import { useTranslation } from 'react-i18next';
import type { QueueMode, QueueOffer } from './spoken-turn';

type Props = {
  queue: QueueOffer;
  attached: boolean;
  disabled: boolean;
  send: (mode: QueueMode) => void;
};
export function QueueOptions({ queue, attached, disabled, send }: Props) {
  const { t } = useTranslation('voice');
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <output className="text-xs text-muted-foreground">
        {t(
          queue === 'blocked'
            ? 'ask.guardBlocked'
            : attached
              ? 'ask.guardAttachments'
              : 'ask.guard',
        )}
      </output>
      {queue === 'busy' && !attached && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => send('followUp')}>
            {t('ask.queue')}
          </Button>
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => send('steer')}>
            {t('ask.steer')}
          </Button>
        </div>
      )}
    </div>
  );
}
