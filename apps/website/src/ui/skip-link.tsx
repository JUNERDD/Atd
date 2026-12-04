import { HashLink } from './hash-link';

/**
 * The first stop for keyboard users, hidden until focused (base.css): it moves focus to the page's
 * `<main>`, which the router then scrolls to.
 */
export function SkipLink({ label }: { label: string }) {
  return (
    <HashLink
      className="skip-link"
      to="#main"
      onClick={() => document.getElementById('main')?.focus({ preventScroll: true })}
    >
      {label}
    </HashLink>
  );
}
