import type { ComponentProps, ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from './icon-button';
import type { StripEdges } from './use-strip-scroll';
import './strip-scroll.css';

type TooltipSide = ComponentProps<typeof IconButton>['tooltipSide'];

/**
 * The ‹ › over a sideways strip's clipped ends (strip-scroll.css): each shows while items continue
 * past its end and scrolls about one visible width (`page`). Pointer affordances only: the keyboard
 * reveals items by moving between them, so these stay out of the tab order and leave focus where it
 * is. Both stay mounted so they can come and go with their end's fade; the strip's `data-clip-*`
 * shows them.
 */
export function StripNav({
  edges,
  page,
  tooltipSide,
}: {
  edges: StripEdges;
  page: (direction: -1 | 1) => void;
  tooltipSide?: TooltipSide;
}) {
  const { t } = useTranslation('common');
  return (
    <>
      <StripNavButton
        side="start"
        shown={edges.start}
        label={t('strip.scrollBack')}
        tooltipSide={tooltipSide}
        onPage={() => page(-1)}
      >
        <ChevronLeft />
      </StripNavButton>
      <StripNavButton
        side="end"
        shown={edges.end}
        label={t('strip.scrollForward')}
        tooltipSide={tooltipSide}
        onPage={() => page(1)}
      >
        <ChevronRight />
      </StripNavButton>
    </>
  );
}

/**
 * One end's button. The wrapper carries the position and the enter and exit (strip-scroll.css), so
 * the button inside can drop its tooltip the moment its end stops clipping: the label goes with the
 * press that reached the end instead of lingering over the leaving button. A hidden button is
 * inert, so the items under it take the pointer.
 */
function StripNavButton({
  side,
  shown,
  label,
  tooltipSide,
  onPage,
  children,
}: {
  side: 'start' | 'end';
  shown: boolean;
  label: string;
  tooltipSide: TooltipSide;
  onPage: () => void;
  children: ReactNode;
}) {
  return (
    <span className="strip-nav" data-side={side} inert={!shown}>
      <IconButton
        label={label}
        size="icon-xs"
        tooltip={shown}
        tooltipSide={tooltipSide}
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onPage}
      >
        {children}
      </IconButton>
    </span>
  );
}
