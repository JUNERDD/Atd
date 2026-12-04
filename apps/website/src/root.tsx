import '@fontsource-variable/doto/wght.css';
import './styles/index.css';
import dotoLatin from '@fontsource-variable/doto/files/doto-latin-wght-normal.woff2?url';
import { useEffect, type ReactNode } from 'react';
import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteLoaderData,
  type LoaderFunctionArgs,
} from 'react-router';
import { LANGUAGE_SCRIPT, MOTION_SCRIPT, THEME_SCRIPT } from './document-scripts';
import { LangProvider } from './i18n/lang-provider';
import { htmlLang } from './i18n/routes';
import { usePage } from './i18n/use-page';
import { initPressFeedback } from './lib/press-feedback';
import { RouteAnnouncer } from './lib/route-announcer';
import { InstantRouteScroll } from './lib/route-scroll';
import { siteFacts } from './lib/site-facts.server';
import { loadedThemeMetas } from './lib/theme';
import { usePageMotion } from './motion/use-motion';

/** Runs for every prerendered page at build time; its facts are fixed for the build. */
export function loader({ request }: LoaderFunctionArgs) {
  return siteFacts(request);
}

/** The build's facts never change in the browser, so navigations never ask for them again. */
export function shouldRevalidate() {
  return false;
}

/**
 * The document every page shares. The head holds the static tags, the inline scripts that must
 * run before first paint (src/document-scripts.ts), the page's own tags (each page route's `meta`,
 * src/seo/route-meta.ts), the display font's preload and the stylesheets; the body ends with the
 * router's scripts and, on production builds, the analytics beacon, which also counts the
 * router's navigations.
 */
export function Layout({ children }: { children: ReactNode }) {
  const { lang } = usePage();
  const facts = useRouteLoaderData<typeof loader>('root');
  return (
    // The inline scripts mark the root (theme, motion) before React hydrates it.
    <html lang={htmlLang[lang]} data-lang={lang} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="color-scheme" content={loadedThemeMetas.colorScheme} />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: light)"
          content={loadedThemeMetas.light}
        />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: dark)"
          content={loadedThemeMetas.dark}
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <link rel="icon" type="image/png" sizes="96x96" href="/favicon.png" />
        <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <Meta />
        {/* The dot-matrix display font, which the hero's first paint depends on. */}
        <link rel="preload" href={dotoLatin} as="font" type="font/woff2" crossOrigin="" />
        <script dangerouslySetInnerHTML={{ __html: MOTION_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: LANGUAGE_SCRIPT }} />
        <Links />
      </head>
      <body>
        {children}
        <InstantRouteScroll />
        <ScrollRestoration />
        <Scripts />
        {facts?.analyticsToken ? (
          <script
            defer
            src="https://static.cloudflareinsights.com/beacon.min.js"
            data-cf-beacon={`{"token": "${facts.analyticsToken}"}`}
          />
        ) : null}
      </body>
    </html>
  );
}

/**
 * Every page: its language for the copy, the entrance motion (started after the page's own
 * effects, so their listeners are in place first) and the announcement of each new page.
 */
export default function App() {
  const { lang } = usePage();
  usePageMotion();
  useEffect(initPressFeedback, []);
  return (
    <LangProvider lang={lang}>
      <Outlet />
      <RouteAnnouncer />
    </LangProvider>
  );
}
