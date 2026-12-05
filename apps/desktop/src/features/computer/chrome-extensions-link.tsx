import type { ReactNode } from 'react';
import { openChromeExtensions } from './chrome-extension';

/**
 * `chrome://extensions` in the setup copy, as a link in the link color, underlined on hover, that
 * opens that page through the shell, in the person's default browser when it is built on Chromium
 * and otherwise in Chrome: the page's own navigation never leaves the app, so the click is handled
 * here. It is the `page` component of the copy's `Trans` (not `link`, an HTML void tag the parser
 * would close empty), whose translation supplies the text.
 */
export function ChromeExtensionsLink({ children }: { children?: ReactNode }) {
  return (
    <a
      href={CHROME_EXTENSIONS_URL}
      className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      onClick={(event) => {
        event.preventDefault();
        void openChromeExtensions();
      }}
    >
      {children}
    </a>
  );
}

const CHROME_EXTENSIONS_URL = 'chrome://extensions';
