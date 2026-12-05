import { Puzzle } from 'lucide-react';
import './chrome-setup-art.css';

/**
 * Hero art for the Atd for Chrome setup modal (`App / Panel modal art · Chrome setup`): over a dark
 * gray oil painting, the Atd app icon and the Chrome mark joined through the extension (Chrome's
 * puzzle piece) by dashed links, with a light running from Atd through the extension into Chrome,
 * the connection the steps below make. Decorative, so hidden from assistive technology.
 */
export function ChromeSetupArt() {
  return (
    <div className="chrome-setup-art" aria-hidden="true">
      <span className="chrome-setup-painting" />
      <span className="chrome-setup-row">
        <span className="chrome-setup-atd" />
        <span className="chrome-setup-link">
          <span className="chrome-setup-light" data-leg="to-extension" />
        </span>
        <span className="chrome-setup-extension">
          <Puzzle />
        </span>
        <span className="chrome-setup-link">
          <span className="chrome-setup-light" data-leg="to-chrome" />
        </span>
        <span className="chrome-setup-chrome" />
      </span>
    </div>
  );
}
