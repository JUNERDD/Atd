import {
  useLoaderData,
  type ClientLoaderFunctionArgs,
  type LoaderFunctionArgs,
} from 'react-router';
import { loadDoc } from 'virtual:atd-docs';
import { docSlugOf, langOfPage, pageFromPath } from '../i18n/routes';
import { usePageSlug } from '../i18n/use-page';
import { DocArticle } from '../pages/docs/doc';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

/** The body of the doc at `url` in its language, from the doc's own chunk. */
async function docBody({ pathname }: URL) {
  const page = pageFromPath(pathname);
  const slug = docSlugOf(page);
  const loading = slug === null ? undefined : loadDoc(slug);
  if (!loading) throw new Error(`No doc at ${pathname}.`);
  return (await loading).body[langOfPage(page, pathname)];
}

/** Runs when the page is prerendered; its result arrives with the page. */
export function loader({ url }: LoaderFunctionArgs) {
  return docBody(url);
}

/** Runs when a link leads here, loading the doc's chunk instead of the prerendered data file. */
export function clientLoader({ url }: ClientLoaderFunctionArgs) {
  return docBody(url);
}

/** One doc; every doc's route renders this module inside the docs' layout (src/routes.ts). */
export default function Doc() {
  return <DocArticle slug={usePageSlug(docSlugOf)} body={useLoaderData<typeof clientLoader>()} />;
}
