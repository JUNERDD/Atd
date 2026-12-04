/**
 * The inline scripts every page's `<head>` runs before first paint (root.tsx). They must work
 * before and without the app's script, so each is self-contained and ignores storage errors.
 */

/**
 * Applies a theme the visitor chose (`atd-theme`, written by lib/theme.ts) to the root and the
 * theme metas, so a light page never flashes dark. The metas are rendered before this script.
 */
export const THEME_SCRIPT = `(() => {
  try {
    const t = localStorage.getItem('atd-theme');
    if (t !== 'light' && t !== 'dark') return;
    document.documentElement.dataset.theme = t;
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.setAttribute('content', t);
    const color = t === 'light' ? '#ffffff' : '#000000';
    document
      .querySelectorAll('meta[name="theme-color"]')
      .forEach((m) => m.setAttribute('content', color));
  } catch {}
})();`;

/**
 * Entrance motion: content is held back for its reveal only when scripts run and the visitor
 * allows motion; set before first paint so nothing shows and then hides (styles/motion.css). The
 * site's bars drop in once a visit: a page opened in a tab where they already have
 * (`atd-bars-entered`, recorded by src/motion/reveal.ts) shows them in place.
 */
export const MOTION_SCRIPT = `if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const root = document.documentElement;
  root.setAttribute('data-motion', '');
  try {
    if (sessionStorage.getItem('atd-bars-entered')) root.setAttribute('data-bars-entered', '');
  } catch {}
}`;

/**
 * Sends visitors whose browser prefers Chinese to the Chinese page until they pick a language
 * themselves: the language links record that choice under `atd-lang`. It runs when a document
 * loads at `/`; a link followed inside the site keeps the language it names.
 */
export const LANGUAGE_SCRIPT = `try {
  if (
    !navigator.webdriver &&
    location.pathname === '/' &&
    !localStorage.getItem('atd-lang') &&
    /^zh\\b/i.test(navigator.language)
  )
    location.replace('/zh' + location.hash);
} catch {}`;
