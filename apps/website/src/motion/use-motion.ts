import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { initReveal, type RevealController } from './reveal';

/**
 * Runs the page's reveal controller from the app root, whose effects run after every section's,
 * so sections' listeners are in place first: it starts once the page has hydrated and scans again
 * after each client navigation, once the new page's content is in place.
 */
export function usePageMotion(): void {
  const { pathname } = useLocation();
  const reveal = useRef<RevealController | null>(null);

  useEffect(() => {
    const controller = initReveal();
    reveal.current = controller;
    return () => {
      controller.stop();
      reveal.current = null;
    };
  }, []);

  useEffect(() => {
    reveal.current?.scan();
  }, [pathname]);
}
