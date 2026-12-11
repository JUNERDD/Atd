import { Link } from 'react-router';
import { docs } from 'virtual:atd-docs';
import { DOC_SECTIONS } from '../../content/docs-sections';
import { useCopy, useLang } from '../../i18n/lang';
import { pagePath } from '../../i18n/routes';
import { docsCopy } from './copy';
import { DocsSearchProvider, DocsSearchTrigger } from './search/docs-search';
import '../blog/blog.css';
import './docs.css';

/**
 * The docs' hub: the heading lit in dots on the page's center line, then each section under its
 * name and summary, its docs as opaque text cards (the blog list's card without an image), each
 * one link showing the doc's place in the section in dots, its title and its description. The
 * search key under the lede finds any doc's text.
 */
export function DocsHub() {
  const t = useCopy(docsCopy);
  const lang = useLang();
  return (
    <DocsSearchProvider>
      <section className="blog docs-hub plate" aria-labelledby="docs-hub-title">
        <div className="blog__inner container">
          <header className="blog__intro" data-reveal-group="" data-reveal-lead="">
            <h1
              id="docs-hub-title"
              className="blog__title dot-text"
              data-reveal="rise"
              data-reveal-delay="80"
            >
              {t.title}
            </h1>
            <p className="blog__lede" data-reveal="fade" data-reveal-delay="200">
              {t.lede}
            </p>
            <div className="docs-hub__search" data-reveal="fade" data-reveal-delay="280">
              <DocsSearchTrigger placement="hub" />
            </div>
          </header>
          {DOC_SECTIONS.map((section) => {
            const inSection = docs.filter((doc) => doc.section === section.id);
            if (inSection.length === 0) return null;
            const headingId = `docs-section-${section.id}`;
            return (
              <section key={section.id} className="docs-hub__section" aria-labelledby={headingId}>
                <header className="docs-hub__head" data-reveal="fade">
                  <h2 id={headingId} className="docs-hub__title">
                    {section.title[lang]}
                  </h2>
                  <p className="docs-hub__summary">{section.summary[lang]}</p>
                </header>
                <ol className="docs-hub__grid">
                  {inSection.map((doc, index) => {
                    const copy = doc.copy[lang];
                    return (
                      <li key={doc.slug} className="docs-hub__item" data-reveal="rise">
                        <Link
                          className="card pressable blog-card docs-card"
                          to={pagePath(lang, `docs/${doc.slug}`)}
                        >
                          <span className="docs-card__index readout" aria-hidden="true">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <h3 className="docs-card__title">{copy.title}</h3>
                          <p className="blog-card__summary docs-card__summary">
                            {copy.description}
                          </p>
                        </Link>
                      </li>
                    );
                  })}
                </ol>
              </section>
            );
          })}
        </div>
      </section>
    </DocsSearchProvider>
  );
}
