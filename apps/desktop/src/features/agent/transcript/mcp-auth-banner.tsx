import { Check, KeyRound, Play, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { McpAuthRequiredDetails } from '@atd/agent-contracts';
import { Badge } from '@atd/ui/components/badge';
import { Button } from '@atd/ui/components/button';
import { Card } from '@atd/ui/components/card';
import { MarketplaceBrand } from '../../service/marketplace-brand';
import type { ViewBlock } from './adapter';
import { mcpAuthRequiredIn, useMcpAuthBanner } from './use-mcp-auth-banner';

/**
 * Inline lazy-connect card at the foot of a turn when a service call stopped on sign-in or missing
 * configuration. Guides the user through sign-in / config via `PluginConnectDialog`, flips to
 * connected once ready, and offers one-click task resume.
 */
function McpAuthBanner({ details, last }: { details: McpAuthRequiredDetails; last: boolean }) {
  const { t } = useTranslation('tasks');
  const {
    state,
    displayName,
    icon,
    category,
    pending,
    issue,
    showResume,
    resumeDisabled,
    connect,
    resume,
  } = useMcpAuthBanner(details, last);

  const isSettled = state === 'connected' || state === 'resumed';
  let title: string;
  let description: string;
  switch (state) {
    case 'signIn':
      title = t('mcpAuth.signInTitle', { name: displayName });
      description = t('mcpAuth.signInDescription', { name: displayName });
      break;
    case 'config':
      title = t('mcpAuth.configTitle', { name: displayName });
      description = t('mcpAuth.configDescription', { name: displayName });
      break;
    case 'connected':
      title = t('mcpAuth.connectedTitle', { name: displayName });
      description = showResume ? t('mcpAuth.connectedDescription') : t('mcpAuth.connectedNote');
      break;
    case 'resumed':
      title = t('mcpAuth.resumedTitle', { name: displayName });
      description = t('mcpAuth.resumedDescription');
      break;
  }

  return (
    <Card
      size="sm"
      role={isSettled ? 'status' : 'alert'}
      data-slot="mcp-auth-banner"
      data-state={state}
      className="py-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4">
        <MarketplaceBrand icon={icon} category={category} name={displayName} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium wrap-anywhere text-foreground">{title}</span>
            {isSettled ? (
              <Badge variant="status" tone="green">
                <Check aria-hidden />
                {t('mcpAuth.connectedReady')}
              </Badge>
            ) : null}
          </div>
          <p className="m-0 text-sm text-muted-foreground">{description}</p>
          {issue ? <p className="m-0 mt-1 text-xs text-destructive">{issue}</p> : null}
        </div>
        {state === 'signIn' ? (
          <Button
            type="button"
            variant="default"
            size="sm"
            className="ml-auto shrink-0 aria-disabled:opacity-50"
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
            onClick={() => {
              if (!pending) void connect();
            }}
          >
            <KeyRound data-icon="inline-start" />
            {t('mcpAuth.connect', { name: displayName })}
          </Button>
        ) : state === 'config' ? (
          <Button
            type="button"
            variant="default"
            size="sm"
            className="ml-auto shrink-0 aria-disabled:opacity-50"
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
            onClick={() => {
              if (!pending) void connect();
            }}
          >
            <SlidersHorizontal data-icon="inline-start" />
            {t('mcpAuth.configure')}
          </Button>
        ) : state === 'connected' && showResume ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto shrink-0 aria-disabled:opacity-50"
            disabled={resumeDisabled}
            aria-busy={pending || undefined}
            onClick={() => {
              if (!resumeDisabled) void resume();
            }}
          >
            <Play data-icon="inline-start" />
            {pending ? t('mcpAuth.resuming') : t('mcpAuth.resume')}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

/** Lazy-connect banners for services that stopped on sign-in or configuration in these steps. */
export function McpAuthBanners({
  steps,
  last = true,
}: {
  steps: readonly ViewBlock[];
  last?: boolean;
}) {
  const entries = mcpAuthRequiredIn(steps);
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((details) => (
        <McpAuthBanner
          key={`${details.pluginId ?? ''}:${details.serverId}`}
          details={details}
          last={last}
        />
      ))}
    </>
  );
}
