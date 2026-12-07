import type { ComponentProps } from 'react';
import { Button } from '@atd/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@atd/ui/components/tooltip';

export function IconButton({
  label,
  children,
  tooltip = true,
  tooltipSide = 'bottom',
  tooltipPinned,
  tooltipDismissOnClick = false,
  ...props
}: ComponentProps<typeof Button> & {
  /** Short tooltip text; use aria-label when the accessible name needs more context. */
  label: string;
  /**
   * Set false to render a bare labeled button with no tooltip. Defaults to true. Triggers that
   * open a menu, popover, or sheet set it false: the overlay they open already names its content.
   */
  tooltip?: boolean;
  tooltipSide?: ComponentProps<typeof TooltipContent>['side'];
  /** Pins the tooltip open while true so a label change can act as feedback; hover, focus, and dismissal behavior resume once it clears. */
  tooltipPinned?: boolean;
  /**
   * Closes the tooltip when the button is pressed, for an action that takes the user elsewhere
   * (switches the view, opens a window), where the label would otherwise linger over the result.
   * It shows again once the pointer leaves and returns, or keyboard focus comes back.
   */
  tooltipDismissOnClick?: boolean;
}) {
  if (!tooltip) {
    return (
      <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props}>
        {children}
      </Button>
    );
  }
  return (
    <Tooltip pinned={tooltipPinned} dismissOnClick={tooltipDismissOnClick}>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide} sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
