import type { ReactNode } from 'react';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { cn } from '@atd/ui/lib/utils';

// An automatic gutter can widen a max-content menu after Radix limits its height.
// Float the thumb in the menu and item padding. Only the track extends into the
// outer padding so the rows keep their original width and hit targets.
export function MenuScrollArea({
  kind,
  children,
}: {
  kind: 'dropdown' | 'context';
  children: ReactNode;
}) {
  return (
    <ScrollArea
      className={cn(
        '-me-0.5',
        kind === 'dropdown'
          ? 'max-h-[calc(var(--radix-dropdown-menu-content-available-height)-8px)]'
          : 'max-h-[calc(var(--radix-context-menu-content-available-height)-8px)]',
      )}
      viewportClassName="me-0.5 max-h-[inherit]"
      barInset="flush"
      gutter="none"
    >
      {children}
    </ScrollArea>
  );
}
