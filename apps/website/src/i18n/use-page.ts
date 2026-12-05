import { useLocation, useMatches } from 'react-router';
import { langOfPage, pageOfRoute, type Lang, type Page } from './routes';

/** The page the router shows (its deepest route's id, see `src/routes.ts`) and its language. */
export function usePage(): { page: Page; lang: Lang } {
  const page = pageOfRoute(useMatches().at(-1)?.id);
  return { page, lang: langOfPage(page, useLocation().pathname) };
}

/**
 * The slug of the post, doc or capability the page shows, for the routes that only render such
 * a page (`slugOf` is `postSlugOf`, `docSlugOf` or `featureSlugOf`).
 */
export function usePageSlug(slugOf: (page: Page) => string | null): string {
  const { page } = usePage();
  const slug = slugOf(page);
  if (slug === null) throw new Error(`The page ${page} has no slug of this kind.`);
  return slug;
}
