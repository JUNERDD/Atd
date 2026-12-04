import { Outlet, useMatches } from 'react-router';
import { usePage } from '../i18n/use-page';
import { useSiteFacts } from '../lib/use-site-facts';
import { SiteFooter } from '../sections/footer';
import { SiteNav } from '../sections/nav';

/**
 * The site's bars around every page but the diagnostic one. They stay mounted from page to page;
 * what sits between them is mounted afresh for each page and language (keyed by the route below
 * this one, so the docs' own layout outlives a move between docs), as a page load did before.
 */
export default function SiteLayout() {
  const { page, lang } = usePage();
  const { stars } = useSiteFacts();
  const matches = useMatches();
  const child = matches[matches.findIndex((match) => match.id === 'site') + 1]?.id;
  return (
    <>
      <SiteNav page={page} initialStars={stars} />
      {/* Focusable so a link that changes the page can move focus here (lib/route-announcer). */}
      <main id="main" tabIndex={-1}>
        <Outlet key={`${lang}:${child}`} />
      </main>
      <SiteFooter page={page} />
    </>
  );
}
