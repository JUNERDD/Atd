import { useRef, useState, type ComponentProps } from 'react';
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
  const [open, setOpen] = useState(false);
  // Default dismissal is pointer leave only: while the pointer hovers the trigger, click,
  // blur, Escape, and scroll closes are ignored so the label (and action feedback such as
  // copy -> copied) stays visible. Without a hover (keyboard focus), blur and Escape still
  // dismiss; otherwise a focus-opened tooltip could never close. `tooltipDismissOnClick` turns
  // a press into a close instead.
  const hoverRef = useRef(false);
  const pressRef = useRef<'keep' | 'dismiss' | null>(null);
  if (!tooltip) {
    return (
      <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props}>
        {children}
      </Button>
    );
  }
  function handleOpenChange(next: boolean) {
    if (next) {
      setOpen(next);
      return;
    }
    if (pressRef.current !== 'dismiss') {
      if (hoverRef.current) return;
      // Keyboard activation without hover keeps the focus tooltip open across the click.
      if (pressRef.current === 'keep') return;
    }
    setOpen(next);
  }
  function handlePointerEnter() {
    hoverRef.current = true;
  }
  function handlePointerLeave() {
    // Runs before the Radix leave-close in the same composed event, so the leave-close
    // observes the cleared flag and is still honored.
    hoverRef.current = false;
  }
  function handlePress() {
    pressRef.current = tooltipDismissOnClick ? 'dismiss' : 'keep';
    // The Radix close runs synchronously later in the same event; clear after it so a
    // later blur or Escape close without hover is still honored.
    queueMicrotask(() => {
      pressRef.current = null;
    });
  }
  return (
    <Tooltip open={tooltipPinned || open} onOpenChange={handleOpenChange}>
      <TooltipTrigger
        asChild
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePress}
        onClick={handlePress}
      >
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
