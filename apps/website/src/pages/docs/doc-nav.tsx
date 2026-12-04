import { ChevronDown, ChevronLeft } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { docs } from 'virtual:atd-docs';
import { DOC_SECTIONS } from '../../content/docs-sections';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { ScrollArea } from '../../ui/scroll-area';
import { docsCopy } from './copy';
import { DocsSearchTrigger } from './search/docs-search';

/**
 * Every doc under its section's name, the current one marked as the page. `idPrefix` keeps the
 * section headings' ids distinct between the two places the list appears.
 */
function DocsNavList({ current, idPrefix }: { current: string; idPrefix: string }) {
  const lang = useLang();
  return DOC_SECTIONS.map((section) => {
    const inSection = docs.filter((doc) => doc.section === section.id);
    if (inSection.length === 0) return null;
    const headingId = `docs-nav-${idPrefix}-${section.id}`;
    return (
      <div key={section.id} className="docs-nav__group">
        <p id={headingId} className="docs-nav__heading">
          {section.title[lang]}
        </p>
        <ul className="docs-nav__list" aria-labelledby={headingId}>
          {inSection.map((doc) => (
            <li key={doc.slug}>
              <Link
                className="docs-nav__link"
                to={pagePath(lang, `docs/${doc.slug}`)}
                aria-current={doc.slug === current ? 'page' : undefined}
              >
                {doc.copy[lang].title}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  });
}

/**
 * The way back to the hub: in the bar above the doc below 1100px, and from 1100px at the top of the
 * list's column, so that column starts where it sticks (docs.css).
 */
export function DocsBackLink() {
  const t = useCopy(docsCopy);
  const lang = useLang();
  return (
    <Link className="btn-plain post__back" to={pagePath(lang, 'docs')} aria-label={t.back}>
      <ChevronLeft aria-hidden="true" />
      {t.title}
    </Link>
  );
}

/**
 * The search key and the list of every doc, in two places of which the page shows one (docs.css):
 * a column beside the text from 1100px, headed by the way back to the hub, and below that a row
 * above the doc holding the search key and a disclosure, closed until opened, that names the doc
 * being read. The lists work before and without the page's script; search needs it. Both stay in
 * place from doc to doc: the disclosure closes once a link in it has led to another doc, and the
 * column keeps its scroll.
 */
export function DocsNav({ current, currentTitle }: { current: string; currentTitle: string }) {
  const t = useCopy(docsCopy);
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [current]);
  return (
    <>
      <div className="docs-tools">
        <DocsSearchTrigger placement="menu" />
        <details ref={menu} className="docs-menu">
          <summary className="docs-menu__toggle">
            <span className="docs-menu__label">{t.menu}</span>
            <span className="docs-menu__current">{currentTitle}</span>
            <ChevronDown className="docs-menu__chevron" aria-hidden="true" />
          </summary>
          <nav className="docs-menu__panel docs-nav" aria-label={t.navLabel}>
            <DocsNavList current={current} idPrefix="menu" />
          </nav>
        </details>
      </div>
      <div className="docs-sidebar">
        <DocsBackLink />
        <DocsSearchTrigger placement="sidebar" />
        <ScrollArea>
          <nav className="docs-nav" aria-label={t.navLabel}>
            <DocsNavList current={current} idPrefix="sidebar" />
          </nav>
        </ScrollArea>
      </div>
    </>
  );
}
