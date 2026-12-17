import { useTranslation } from 'react-i18next';
import { SettingsDisclosure } from '../settings/settings-disclosure';
import { RefreshCw } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from '@atd/ui/components/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@atd/ui/components/dialog';
import { Progress } from '@atd/ui/components/progress';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { cn } from '@atd/ui/lib/utils';
import type { Connection, ProviderUsage } from '../../client/providers/schema';
import { ManageChatGPTUsage } from './chatgpt-plan';
import { ProviderUsagePlaceholder } from './provider-placeholder';
import { WINDOW_LABELS, balanceText, money, percent, resetIn } from './provider-usage-format';
import {
  isChatGPTConnection,
  providerUsageAvailable,
  usageUnavailableKey,
  useProviderUsage,
} from './use-provider-usage';

/** The full allowance and balance dialog for one connection, with a manual refresh. */
export function ProviderUsageDialog({
  connection,
  onClose,
}: {
  connection: Connection | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation('providers');
  const query = useProviderUsage(connection);
  const available = providerUsageAvailable(connection);
  const chatgptConnected = Boolean(
    isChatGPTConnection(connection) && connection?.connected && !connection.credentialIssue,
  );
  const chatgptManaged = chatgptConnected && Boolean(connection?.chatgptPlanEnabled);
  const chatgptPlanDisabled = chatgptConnected && !connection?.chatgptPlanEnabled;
  const usage: ProviderUsage | undefined = available ? query.data : undefined;
  const unavailableKey = connection
    ? usageUnavailableKey(connection)
    : 'connections.usage.unavailable';
  const gated = !connection
    ? null
    : !connection.connected || connection.credentialIssue
      ? t(unavailableKey)
      : null;
  return (
    <Dialog
      open={Boolean(connection)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="panel-dialog max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('connections.usage.title', { name: connection?.name ?? '' })}
          </DialogTitle>
          <DialogDescription>{t('connections.usage.description')}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="panel-dialog-scroll" gutter="stable" scrollShadow>
          <div className="panel-dialog-body">
            {gated && <p className="text-sm text-muted-foreground">{gated}</p>}
            {chatgptManaged && (
              <p className="text-sm text-muted-foreground">{t('chatgpt.manageUsageDescription')}</p>
            )}
            {chatgptPlanDisabled && (
              <p className="text-sm text-muted-foreground">
                {t('chatgpt.planDisabledDescription')}
              </p>
            )}
            {query.readPhase === 'loading' && (
              <ProviderUsagePlaceholder label={t('connections.usage.loading')} />
            )}
            {query.readPhase === 'paused' && (
              <p className="text-sm text-muted-foreground">
                {t('connections.usage.pausedForKeychain')}
              </p>
            )}
            {usage?.kind === 'unsupported' && (
              <p className="text-sm text-muted-foreground">{t('connections.usage.unsupported')}</p>
            )}
            {usage?.kind === 'unavailable' && (
              <p className="text-sm text-muted-foreground">{t(unavailableKey)}</p>
            )}
            {(usage?.kind === 'error' || query.readPhase === 'error') && (
              <div className="grid gap-2">
                <p className="text-sm text-destructive">{t('connections.usage.error')}</p>
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <SettingsDisclosure>{t('connections.usage.details')}</SettingsDisclosure>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div>
                      <p className="pt-2 text-xs wrap-anywhere whitespace-pre-wrap">
                        {usage?.kind === 'error'
                          ? usage.message
                          : query.error instanceof Error
                            ? query.error.message
                            : String(query.error)}
                      </p>
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </div>
            )}
            {usage?.kind === 'ok' && query.isError && (
              <p className="text-xs text-destructive">{t('connections.usage.refreshFailed')}</p>
            )}
            {usage?.kind === 'ok' &&
              usage.windows.map((window) => {
                const reset = resetIn(window.resetsAt, i18n.language);
                return (
                  <div key={window.id} className="grid gap-1.5">
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span>{t(WINDOW_LABELS[window.id])}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {percent(window.usedRatio)}
                      </span>
                    </div>
                    <Progress value={window.usedRatio * 100} />
                    {reset && (
                      <p className="text-xs text-muted-foreground">
                        {t('connections.usage.resetsIn', { time: reset })}
                      </p>
                    )}
                  </div>
                );
              })}
            {usage?.kind === 'ok' && usage.balance && (
              <div
                data-slot="usage-balance"
                data-separated={usage.windows.length > 0}
                className={cn(
                  'grid gap-1 text-sm',
                  usage.windows.length > 0 && 'border-t border-border pt-3',
                )}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span>{t('connections.usage.balance')}</span>
                  <span className="tabular-nums">{balanceText(usage.balance, i18n.language)}</span>
                </div>
                {usage.balance.monthlyLimitEnabled &&
                  usage.balance.monthlyLimit !== undefined &&
                  usage.balance.monthlyUsed !== undefined && (
                    <p className="text-xs text-muted-foreground">
                      {t('connections.usage.monthly', {
                        used: money(
                          usage.balance.monthlyUsed,
                          usage.balance.currency,
                          i18n.language,
                        ),
                        limit: money(
                          usage.balance.monthlyLimit,
                          usage.balance.currency,
                          i18n.language,
                        ),
                      })}
                    </p>
                  )}
              </div>
            )}
            {usage?.kind === 'ok' && !usage.windows.length && !usage.balance && (
              <p className="text-sm text-muted-foreground">{t('connections.usage.empty')}</p>
            )}
          </div>
        </ScrollArea>
        <DialogFooter>
          {chatgptManaged ? (
            <ManageChatGPTUsage variant="outline" size="sm" />
          ) : chatgptPlanDisabled ? null : (
            <Button
              variant="outline"
              size="sm"
              disabled={!available || query.isFetching}
              onClick={() => void query.refresh()}
            >
              <RefreshCw />
              {t('connections.usage.retry')}
            </Button>
          )}
          <Button size="sm" onClick={onClose}>
            {t('connections.usage.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
