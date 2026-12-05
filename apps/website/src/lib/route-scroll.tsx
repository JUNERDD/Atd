import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * Keeps the root's smooth scrolling (base.css) for links within a page: a new page, or a step
 * through history, lands at once, as a page load does. Render it just before
 * `<ScrollRestoration>`, whose layout effect scrolls after this one's in the same commit; smooth
 * scrolling returns once the commit is done. The style is read back at once because Chrome does
 * not update styles before a scroll to the top, which would still find the root smooth.
 */
export function InstantRouteScroll() {
  const location = useLocation();
  const type = useNavigationType();
  const shown = useRef(location.pathname);

  useLayoutEffect(() => {
    const samePage = shown.current === location.pathname;
    shown.current = location.pathname;
    if (samePage && type !== 'POP') return;
    const root = document.documentElement;
    root.style.scrollBehavior = 'auto';
    void getComputedStyle(root).scrollBehavior;
    queueMicrotask(() => root.style.removeProperty('scroll-behavior'));
  }, [location, type]);

  return null;
}
