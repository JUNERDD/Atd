import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ScrollArea } from '@atd/ui/components/scroll-area';
import { cn } from '@atd/ui/lib/utils';
import { useOverlayFooter } from '../../components/use-overlay-footer';

/** Page-wide actions stay at the bottom of the content column, outside its scroller. */
export function SettingsActionPage({
  children,
  actions,
  columnClassName,
}: {
  children: ReactNode;
  actions: ReactNode;
  columnClassName?: string;
}) {
  const footer = useOverlayFooter<HTMLElement>();
  const viewport = useRef<HTMLDivElement>(null);
  // Activity keeps visited pages mounted. Reopening a section starts at the top, before search reveals a row.
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, []);

  return (
    <section className="settings-editor settings-action-page">
      <ScrollArea
        className="settings-page-scroll"
        viewportClassName="overlay-footer-fade"
        viewportRef={viewport}
        gutter="none"
        scrollShadow
      >
        <div className="settings-editor-inner">
          <div className={columnClassName}>{children}</div>
        </div>
      </ScrollArea>
      <footer ref={footer} className={cn('overlay-footer settings-page-actions', columnClassName)}>
        {actions}
      </footer>
    </section>
  );
}
