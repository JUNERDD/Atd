import type { ComponentProps } from 'react';
import { useLinkClickHandler } from 'react-router';

/**
 * A link to a section of the page it is on. Its `href` stays the bare `#id`, as the prerendered
 * page has it (a `<Link>` would resolve it against the prerender's own address, which differs from
 * the browser's), while a click goes through the router, so the history entry it adds restores
 * like any other (`<ScrollRestoration>` scrolls to the section).
 */
export function HashLink({
  to,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<'a'>, 'href'> & { to: `#${string}` }) {
  const follow = useLinkClickHandler<HTMLAnchorElement>(to);
  return (
    <a
      {...props}
      href={to}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) follow(event);
      }}
    >
      {children}
    </a>
  );
}
