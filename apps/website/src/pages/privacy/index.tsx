import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router';
import { privacyPolicy } from '../../content/privacy-policy';
import { site } from '../../content/site';
import { useCopy, useLang } from '../../i18n/lang';
import { langPath, pagePath } from '../../i18n/routes';
import { PostContents, type PostSection } from '../blog/contents';
import { renderInlines } from '../blog/inlines';
import { privacyLabels } from './copy';
import '../blog/blog.css';
import './privacy.css';

/**
 * The bilingual `/privacy` and `/zh/privacy` policy page, styled with the site's monochrome
 * reading layout (`blog.css`): centered header on narrow viewports (aligned with the reading
 * column from 1100px), sticky table of contents beside the sections, and closing source/download
 * actions.
 */
export function PrivacyPolicyPage() {
  const t = useCopy(privacyLabels);
  const copy = useCopy(privacyPolicy.copy);
  const lang = useLang();
  const sections: PostSection[] = copy.sections.map((section) => ({
    href: `#${section.id}`,
    label: section.title,
  }));

  return (
    <article className="post privacy-policy plate" aria-labelledby="privacy-title">
      <div className="post__inner container">
        <header className="post__hero" data-reveal-group="" data-reveal-lead="">
          <p className="post__release readout" data-reveal="decode">
            {copy.eyebrow}
          </p>
          <h1 id="privacy-title" className="post__title" data-reveal="rise" data-reveal-delay="80">
            {copy.title}
          </h1>
          <p className="post__summary" data-reveal="fade" data-reveal-delay="160">
            {copy.lede}
          </p>
          <p className="legend" data-reveal="fade" data-reveal-delay="240">
            <time dateTime={privacyPolicy.updated}>{copy.updatedLabel}</time>
          </p>
        </header>
        <div className="post__body">
          <PostContents title={t.contents} sections={sections} />
          <div className="post__main">
            {copy.sections.map((section) => (
              <section
                key={section.id}
                id={section.id}
                className="post__section"
                aria-labelledby={`${section.id}-title`}
                data-reveal="rise"
              >
                <div className="post__copy">
                  <h2 id={`${section.id}-title`} className="post__heading">
                    {section.title}
                  </h2>
                  {section.paragraphs.map((paragraph, index) => (
                    <p key={index} className="post__text">
                      {renderInlines(paragraph)}
                    </p>
                  ))}
                  {section.points && section.points.length > 0 ? (
                    <ul className="post__list">
                      {section.points.map((point, index) => (
                        <li key={index}>{renderInlines(point)}</li>
                      ))}
                    </ul>
                  ) : null}
                  {section.subsections?.map((sub) => (
                    <div key={sub.id} id={sub.id} className="privacy-policy__subsection">
                      <h3 className="privacy-policy__subheading">{sub.title}</h3>
                      {sub.paragraphs.map((paragraph, index) => (
                        <p key={index} className="post__text">
                          {renderInlines(paragraph)}
                        </p>
                      ))}
                      {sub.points && sub.points.length > 0 ? (
                        <ul className="post__list">
                          {sub.points.map((point, index) => (
                            <li key={index}>{renderInlines(point)}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
        <footer className="post__end">
          <p className="post__end-release readout">{t.release(site.version)}</p>
          <div className="post__actions">
            <Link className="btn-filled btn-large" to={`${langPath[lang]}#download`}>
              {t.download}
            </Link>
            <Link className="btn-plain" to={pagePath(lang, 'features/privacy')}>
              {t.controls}
              <ArrowRight aria-hidden="true" />
            </Link>
            <a className="btn-plain" href={site.repoUrl} target="_blank" rel="noopener noreferrer">
              {t.source}
              <ArrowUpRight aria-hidden="true" />
            </a>
          </div>
        </footer>
      </div>
    </article>
  );
}
