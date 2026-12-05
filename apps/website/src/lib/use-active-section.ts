import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';

/**
 * Which of the sections behind `hrefs` (`#id` links) is under the reading line, a third of the way
 * down the viewport, or `null` above the first of them (over the hero). Only the sections are
 * observed, against a 1 px band at the line, so scrolling costs nothing between boundaries. The
 * sections are found again on each page, since the router mounts each page's content afresh.
 */
export function useActiveSection(hrefs: readonly string[]): string | null {
  const { pathname } = useLocation();
  const key = hrefs.join(' ');
  const scope = `${pathname} ${key}`;
  const [found, setFound] = useState<{ scope: string; active: string | null }>({
    scope,
    active: null,
  });

  useEffect(() => {
    const sections = key
      .split(' ')
      .map((href) => document.getElementById(href.slice(1)))
      .filter((element): element is HTMLElement => element !== null);
    if (sections.length === 0) return;
    const under = new Set<string>();
    let observer: IntersectionObserver | null = null;

    const observe = () => {
      observer?.disconnect();
      under.clear();
      const line = Math.round(innerHeight / 3);
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) under.add(entry.target.id);
            else under.delete(entry.target.id);
          }
          const current = sections.find((section) => under.has(section.id));
          setFound({ scope, active: current ? `#${current.id}` : null });
        },
        { rootMargin: `-${line}px 0px -${Math.max(0, innerHeight - line - 1)}px 0px` },
      );
      for (const section of sections) observer.observe(section);
    };

    observe();
    window.addEventListener('resize', observe, { passive: true });
    return () => {
      window.removeEventListener('resize', observe);
      observer?.disconnect();
    };
  }, [scope, key]);

  return found.scope === scope ? found.active : null;
}
