import { useEffect, useRef, type ComponentProps } from 'react';
import { Link } from 'react-router';
import { site } from '../../content/site';
import { useCopy, useLang } from '../../i18n/lang';
import {
  docSlugOf,
  langPath,
  pagePath,
  pluginSlugOf,
  postSlugOf,
  type Page,
} from '../../i18n/routes';
import { formatGitHubStars, GITHUB_STARS_FALLBACK } from '../../lib/github-stars';
import { useActiveSection } from '../../lib/use-active-section';
import { useGitHubStars } from '../../lib/use-github-stars';
import { HashLink } from '../../ui/hash-link';
import { SkipLink } from '../../ui/skip-link';
import { navCopy } from './copy';
import { GitHubMark } from './github-mark';
import './nav.css';

const BACKDROP_SCROLL_RANGE_PX = 120;

/** A link to one of the home page's sections: `#cases` on the home page, `/#cases` elsewhere. */
function SectionLink({
  home,
  hash,
  ...props
}: Omit<ComponentProps<'a'>, 'href'> & { home: boolean; hash: `#${string}` }) {
  const lang = useLang();
  return home ? (
    <HashLink to={hash} {...props} />
  ) : (
    <Link to={`${langPath[lang]}${hash}`} {...props} />
  );
}

/**
 * The page's control strip: a full-width glass bar fixed at the top of the viewport. It carries
 * the name, the section links, the docs' and the blog's (each lit on its hub and the pages under
 * it), the GitHub Star key, and the download key, which leads to the download plate where the
 * visitor picks their Mac's chip. On another page the section links and the key lead back to the
 * home page's sections.
 */
export function SiteNav({
  page,
  initialStars = GITHUB_STARS_FALLBACK,
}: {
  page: Page;
  initialStars?: number;
}) {
  const t = useCopy(navCopy);
  const lang = useLang();
  const home = page === 'home';
  const active = useActiveSection(home ? t.links.map((link) => link.href) : []);
  const stars = useGitHubStars(initialStars);
  const starCount = formatGitHubStars(stars);
  const githubLabel = t.github.ariaLabel(starCount);
  const backdropRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop || CSS.supports('animation-timeline', 'scroll()')) return;
    const sync = () => {
      const progress = Math.min(1, Math.max(0, window.scrollY / BACKDROP_SCROLL_RANGE_PX));
      backdrop.style.setProperty('--nav-scroll', progress.toFixed(4));
    };
    sync();
    window.addEventListener('scroll', sync, { passive: true });
    return () => window.removeEventListener('scroll', sync);
  }, []);

  return (
    <>
      <SkipLink label={t.skip} />
      <header className="nav" data-reveal="drop" data-reveal-delay="420">
        <div ref={backdropRef} className="nav__backdrop glass" aria-hidden="true" />
        <nav className="nav__bar" aria-label={t.label}>
          <Link className="nav__brand" to={langPath[lang]} aria-label={t.home}>
            <span className="nav__mark" aria-hidden="true" />
            <span className="nav__word" aria-hidden="true">
              {site.name}
            </span>
          </Link>
          <ul className="nav__links">
            {t.links.map((link) => (
              <li key={link.href}>
                <SectionLink
                  className="nav__link"
                  home={home}
                  hash={link.href}
                  aria-current={active === link.href ? 'location' : undefined}
                >
                  {link.label}
                </SectionLink>
              </li>
            ))}
            <li>
              <Link
                className="nav__link"
                to={pagePath(lang, 'plugins')}
                aria-current={
                  page === 'plugins' ? 'page' : pluginSlugOf(page) !== null ? 'true' : undefined
                }
              >
                {t.plugins}
              </Link>
            </li>
            <li>
              <Link
                className="nav__link"
                to={pagePath(lang, 'docs')}
                aria-current={
                  page === 'docs' ? 'page' : docSlugOf(page) !== null ? 'true' : undefined
                }
              >
                {t.docs}
              </Link>
            </li>
            <li>
              <Link
                className="nav__link"
                to={pagePath(lang, 'blog')}
                aria-current={
                  page === 'blog' ? 'page' : postSlugOf(page) !== null ? 'true' : undefined
                }
              >
                {t.blog}
              </Link>
            </li>
          </ul>
          <div className="nav__end">
            <a
              className="btn-bordered nav__github"
              href={site.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={githubLabel}
              title={githubLabel}
            >
              <GitHubMark />
              <span className="nav__github-label">{t.github.label}</span>
              <span className="nav__github-count">{starCount}</span>
            </a>
            <SectionLink className="btn-filled nav__cta" home={home} hash="#download">
              {t.download}
            </SectionLink>
          </div>
        </nav>
      </header>
    </>
  );
}
