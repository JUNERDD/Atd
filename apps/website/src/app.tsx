import type { DocContent } from './content/docs-schema';
import { LangProvider } from './i18n/lang-provider';
import { docSlugOf, featureSlugOf, postSlugOf, type Lang, type Page } from './i18n/routes';
import { GITHUB_STARS_FALLBACK } from './lib/github-stars';
import { usePageMotion } from './motion/use-motion';
import { BlogIndex } from './pages/blog';
import { BlogPostPage } from './pages/blog/post';
import { DebugPage } from './pages/debug';
import { DocsHub } from './pages/docs';
import { DocPage } from './pages/docs/doc';
import { FaqPage } from './pages/faq';
import { FeaturesHub } from './pages/features';
import { CapabilityPage } from './pages/features/capability';
import { NotFoundPage } from './pages/not-found';
import { CasesSection } from './sections/cases';
import { DownloadSection } from './sections/download';
import { FeaturesSection } from './sections/features';
import { SiteFooter } from './sections/footer';
import { HeroSection } from './sections/hero';
import { SiteNav } from './sections/nav';

/** What the page's `<main>` holds: the home page's sections, or the one page the route names. */
function PageMain({ page, doc }: { page: Page; doc: DocContent | undefined }) {
  if (page === 'not-found') return <NotFoundPage />;
  if (page === 'blog') return <BlogIndex />;
  if (page === 'features') return <FeaturesHub />;
  if (page === 'faq') return <FaqPage />;
  if (page === 'docs') return <DocsHub />;
  const docSlug = docSlugOf(page);
  if (docSlug !== null) return <DocPage slug={docSlug} content={doc} />;
  const post = postSlugOf(page);
  if (post !== null) return <BlogPostPage slug={post} />;
  const feature = featureSlugOf(page);
  if (feature !== null) return <CapabilityPage slug={feature} />;
  return (
    <>
      <HeroSection />
      <CasesSection />
      <FeaturesSection />
      <DownloadSection />
    </>
  );
}

/**
 * The whole page, rendered once per language by the prerender step and hydrated in the browser. A
 * doc's page also takes the doc's body, which each entry loads, a chunk of its own, before rendering.
 */
export function App({
  lang,
  page = 'home',
  initialStars = GITHUB_STARS_FALLBACK,
  doc,
}: {
  lang: Lang;
  page?: Page;
  initialStars?: number;
  doc?: DocContent | undefined;
}) {
  usePageMotion();
  return (
    <LangProvider lang={lang}>
      {page === 'debug' ? (
        <DebugPage />
      ) : (
        <>
          <SiteNav page={page} initialStars={initialStars} />
          <main id="main">
            <PageMain page={page} doc={doc} />
          </main>
          <SiteFooter page={page} />
        </>
      )}
    </LangProvider>
  );
}
