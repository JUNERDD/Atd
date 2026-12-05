import type { TFunction } from 'i18next';
import { Badge } from '@atd/ui/components/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';
import type { Connection } from '../../client/providers/schema';
import { providerStatus } from './provider-status';

/**
 * The connection's status as a mark on the row's first line. A routine state shows only its 14px
 * icon, named for assistive technology by the full status line; a state that needs the user to act
 * keeps its label beside the icon. Both show the full status line (`description`) in a tooltip,
 * for which the mark takes the pointer inside the open row.
 */
export function ProviderStatusBadge({
  connection,
  verified,
  description,
  t,
}: {
  connection: Connection;
  verified: boolean;
  description: string;
  t: TFunction<'providers'>;
}) {
  const status = providerStatus(connection, verified, t);
  const Icon = status.icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {status.label === undefined ? (
          <span className="provider-status-mark provider-status-icon" data-tone={status.tone}>
            <Icon aria-hidden />
            <span className="sr-only">{description}</span>
          </span>
        ) : (
          <Badge
            variant="outline"
            className="provider-status-mark font-normal"
            data-tone={status.tone}
          >
            <Icon aria-hidden />
            {status.label}
          </Badge>
        )}
      </TooltipTrigger>
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  );
}
