import { Check, Copy, Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useCopy, useLang } from '../../i18n/lang';
import { langPath } from '../../i18n/routes';
import { ScrollArea } from '../../ui/scroll-area';
import { pluginsCopy } from './copy';

const CANONICAL_ORIGIN = 'https://atd.best';
const COPY_RESET_MS = 2500;

/**
 * Primary One-Click Install action bar (`atd://plugins/<slug>`). Clicking the install link lets
 * macOS hand off to Atd while setting `data-install-opened="true"` to reveal a calm fallback strip
 * with permission-review guidance, copyable canonical URL, and a link to download Atd.
 */
export function PluginInstallBar({ slug }: { slug: string }) {
  const t = useCopy(pluginsCopy).install;
  const lang = useLang();
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const installHref = `atd://plugins/${slug}`;
  const canonicalUrl = `${CANONICAL_ORIGIN}/plugins/${slug}`;
  const downloadHref = `${langPath[lang]}#download`;

  const copyUrl = () => {
    void navigator.clipboard
      ?.writeText(canonicalUrl)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), COPY_RESET_MS);
      })
      .catch(() => {
        setCopied(false);
      });
  };

  return (
    <div className="plugin-install" data-install-opened={opened ? 'true' : 'false'}>
      <div className="plugin-install__primary">
        <a
          className="btn-filled btn-large plugin-install__cta"
          href={installHref}
          onClick={() => setOpened(true)}
        >
          {t.cta}
        </a>
        <button
          type="button"
          className="btn-bordered plugin-install__manual"
          aria-expanded={opened}
          onClick={() => setOpened((current) => !current)}
        >
          {t.manualToggle}
        </button>
      </div>

      <div
        className="card plugin-install__fallback"
        data-install-opened={opened ? 'true' : 'false'}
        hidden={!opened}
      >
        <p className="plugin-install__note">{t.reviewNote}</p>
        <div className="plugin-install__url-row">
          <ScrollArea orientation="horizontal">
            <code className="plugin-install__url">{canonicalUrl}</code>
          </ScrollArea>
        </div>
        <div className="plugin-install__actions">
          <button
            type="button"
            className="btn-bordered plugin-install__copy"
            data-copied={copied ? 'true' : 'false'}
            onClick={copyUrl}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? t.copiedUrl : t.copyUrl}</span>
          </button>
          <Link className="btn-plain plugin-install__download" to={downloadHref}>
            <Download aria-hidden="true" />
            <span>{t.downloadAtd}</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
