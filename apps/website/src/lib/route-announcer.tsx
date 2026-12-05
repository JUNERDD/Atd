import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';

/**
 * What a page load does for assistive technology, done when the router changes pages instead:
 * focus moves to the new page's `<main>` (without scrolling, which `<ScrollRestoration>` owns), and
 * a polite live region (`<output>`, a status) reads out its title. A change of hash alone stays on the page and keeps
 * focus where it is. React Router leaves both to the app (its accessibility guide).
 */
export function RouteAnnouncer() {
  const { pathname } = useLocation();
  const shown = useRef(pathname);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    document.getElementById('main')?.focus({ preventScroll: true });
    setMessage(document.title);
  }, [pathname]);

  return <output className="sr-only">{message}</output>;
}
