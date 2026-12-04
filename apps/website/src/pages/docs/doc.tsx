import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { docs } from 'virtual:atd-docs';
import type { DocBody, DocEntry } from '../../content/docs-schema';
import { docSection } from '../../content/docs-sections';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { PostContents } from '../blog/contents';
import { renderInlines } from '../blog/inlines';
import { docsCopy } from './copy';
import { DocBlockView } from './doc-blocks';
import { DocsNav } from './doc-nav';
import { DocsSearchProvider } from './search/docs-search';
import '../blog/blog.css';
import './docs.css';

/** The docs before and after this one, in the hub's order, as two cards. */
function DocsPager({
  previous,
  next,
}: {
  previous: DocEntry | undefined;
  next: DocEntry | undefined;
}) {
  const t = useCopy(docsCopy);
  const lang = useLang();
  const link = (entry: DocEntry, direction: 'previous' | 'next') => (
    <Link
      className="card pressable blog-card docs-card doc__pager-link"
      data-direction={direction}
      to={pagePath(lang, `docs/${entry.slug}`)}
    >
      <span className="legend doc__pager-label">
        {direction === 'previous' ? <ChevronLeft aria-hidden="true" /> : null}
        {t[direction]}
        {direction === 'next' ? <ChevronRight aria-hidden="true" /> : null}
      </span>
      <span className="docs-card__title">{entry.copy[lang].title}</span>
    </Link>
  );
  return (
    <nav className="doc__pager" aria-label={t.pager}>
      {previous ? link(previous, 'previous') : null}
      {next ? link(next, 'next') : null}
    </nav>
  );
}

/** The doc a docs page shows, which its route guarantees exists (src/routes.ts). */
function docEntry(slug: string): { entry: DocEntry; index: number } {
  const index = docs.findIndex((doc) => doc.slug === slug);
  const entry = docs[index];
  if (!entry) throw new Error(`No doc ${slug}.`);
  return { entry, index };
}

/**
 * What every doc's page shares, a sibling of a post's reading layout (blog.css): the back bar to
 * the hub, then the list of every doc beside the doc itself (`children`, `DocArticle`). docs.css
 * arranges them in one column, then from 1100px with the list beside the doc, and from 1280px
 * with the doc's contents in a column of their own.
 */
export function DocShell({ slug, children }: { slug: string; children: ReactNode }) {
  const t = useCopy(docsCopy);
  const lang = useLang();
  const { entry } = docEntry(slug);
  return (
    <DocsSearchProvider>
      <article className="post doc plate" aria-labelledby="doc-page-title">
        <div className="post__inner doc__inner container">
          <div className="post__bar">
            <Link className="btn-plain post__back" to={pagePath(lang, 'docs')} aria-label={t.back}>
              <ChevronLeft aria-hidden="true" />
              {t.title}
            </Link>
          </div>
          <div className="doc__layout">
            <DocsNav current={slug} currentTitle={entry.copy[lang].title} />
            {children}
          </div>
        </div>
      </article>
    </DocsSearchProvider>
  );
}

/**
 * One doc in its language: the header (the section's name in dots, the title, the description
 * and the date), the contents, the text and the way to the neighbouring docs.
 */
export function DocArticle({ slug, body }: { slug: string; body: DocBody }) {
  const t = useCopy(docsCopy);
  const lang = useLang();
  const { entry, index } = docEntry(slug);
  const copy = entry.copy[lang];
  const sectionName = docSection(entry.section).title[lang];
  return (
    <>
      <header className="post__hero doc__hero" data-reveal-group="">
        <p className="post__release readout" data-reveal="decode">
          {sectionName}
        </p>
        <h1
          id="doc-page-title"
          className="post__title doc__title"
          data-reveal="rise"
          data-reveal-delay="80"
        >
          {copy.title}
        </h1>
        <p className="post__summary doc__summary" data-reveal="fade" data-reveal-delay="160">
          {copy.description}
        </p>
        <p className="legend" data-reveal="fade" data-reveal-delay="240">
          <time dateTime={entry.updated}>{t.updated(copy.updatedLabel)}</time>
        </p>
      </header>
      {copy.headings.length === 0 ? null : (
        <PostContents
          title={t.contents}
          sections={copy.headings.map((heading) => ({
            href: `#${heading.id}`,
            label: heading.label,
          }))}
        />
      )}
      <div className="doc__main">
        {body.intro.length === 0 ? null : (
          <div className="doc__flow">
            {body.intro.map((block, blockIndex) => (
              <DocBlockView key={blockIndex} block={block} />
            ))}
          </div>
        )}
        {body.sections.map((section) => (
          <section key={section.id} id={section.id} className="doc__section doc__flow">
            <h2 className="post__heading doc__h2">{renderInlines(section.title)}</h2>
            {section.blocks.map((block, blockIndex) => (
              <DocBlockView key={blockIndex} block={block} />
            ))}
          </section>
        ))}
      </div>
      {docs.length > 1 ? <DocsPager previous={docs[index - 1]} next={docs[index + 1]} /> : null}
    </>
  );
}
