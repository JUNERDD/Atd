import { Check, ChevronDown, Copy, Download, PackageOpen } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { PluginEntry } from '../../content/plugins-schema';
import { useCopy, useLang } from '../../i18n/lang';
import { langPath } from '../../i18n/routes';
import { ScrollArea } from '../../ui/scroll-area';
import { formatBytes, pluginsCopy } from './copy';

const CANONICAL_ORIGIN = 'https://atd.best';
const COPY_RESET_MS = 2500;

/**
 * Install in Atd: the `atd://plugins/<slug>` link hands the plugin to Atd, which opens its install
 * review. Following it (or the plain disclosure beside it, the one secondary action) shows the
 * fallback: the plugin's address to paste in Settings › Extensions › Add › Install plugin, Download
 * Atd, and the plugin's own archive.
 * `secondary` replaces the toggle (the featured card links to the details instead); the fallback
 * still opens when the install link is followed.
 */
export function PluginInstallBar({
  plugin,
  secondary,
}: {
  plugin: Pick<PluginEntry, 'slug' | 'tarball' | 'bytes'>;
  secondary?: ReactNode;
}) {
  const t = useCopy(pluginsCopy).install;
  const lang = useLang();
  const fallbackId = useId();
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const canonicalUrl = `${CANONICAL_ORIGIN}/plugins/${plugin.slug}`;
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
          href={`atd://plugins/${plugin.slug}`}
          onClick={() => setOpened(true)}
        >
          <PackageOpen aria-hidden="true" />
          {t.cta}
        </a>
        {secondary ?? (
          <button
            type="button"
            className="btn-plain btn-large plugin-install__more"
            aria-expanded={opened}
            aria-controls={fallbackId}
            onClick={() => setOpened((current) => !current)}
          >
            {t.more}
            <ChevronDown className="plugin-install__chevron" aria-hidden="true" />
          </button>
        )}
      </div>

      <div id={fallbackId} className="card plugin-install__fallback" hidden={!opened}>
        <p className="plugin-install__title">{t.fallbackTitle}</p>
        <p className="plugin-install__text">{t.fallbackText}</p>
        <div className="plugin-install__url-row">
          <ScrollArea orientation="horizontal">
            <code className="plugin-install__url">{canonicalUrl}</code>
          </ScrollArea>
          <button
            type="button"
            className="btn-bordered plugin-install__copy"
            data-copied={copied ? 'true' : 'false'}
            onClick={copyUrl}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span aria-live="polite">{copied ? t.copiedUrl : t.copyUrl}</span>
          </button>
        </div>
        <div className="plugin-install__actions">
          <Link className="btn-plain plugin-install__link" to={`${langPath[lang]}#download`}>
            <Download aria-hidden="true" />
            <span>{t.downloadAtd}</span>
          </Link>
          <a className="btn-plain plugin-install__link" href={plugin.tarball} download>
            <Download aria-hidden="true" />
            <span>{t.archive(formatBytes(plugin.bytes))}</span>
          </a>
        </div>
      </div>
    </div>
  );
}
