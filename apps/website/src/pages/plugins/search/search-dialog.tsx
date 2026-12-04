import { Command } from 'cmdk';
import { Package, Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { plugins } from 'virtual:atd-plugins';
import { useCopy, useLang } from '../../../i18n/lang';
import { pagePath } from '../../../i18n/routes';
import { ScrollArea } from '../../../ui/scroll-area';
import { pluginsCopy } from '../copy';
import type { PluginSearchHit } from './engine';
import { usePluginsSearch } from './use-plugins-search';
import '../../docs/search/search.css';

type Select = (href: string) => void;

function HitItem({ hit, select }: { hit: PluginSearchHit; select: Select }) {
  const t = useCopy(pluginsCopy);
  const { record, snippet } = hit;
  const trail = `${t.categoryNames[record.category]} · ${t.layerShort(record.layer)}`;
  return (
    <Command.Item className="docs-search__item" value={record.id} onSelect={() => select(hit.href)}>
      <Package className="docs-search__icon" aria-hidden="true" />
      <span className="docs-search__body">
        <span className="docs-search__trail">{trail}</span>
        <span className="docs-search__title">{record.title}</span>
        {snippet.parts.length === 0 ? null : (
          <span className="docs-search__snippet">
            {snippet.before ? '…' : null}
            {snippet.parts.map((part, index) =>
              part.mark ? (
                <mark key={index} className="docs-search__mark">
                  {part.text}
                </mark>
              ) : (
                part.text
              ),
            )}
            {snippet.after ? '…' : null}
          </span>
        )}
      </span>
    </Command.Item>
  );
}

function Browse({ select }: { select: Select }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  return (
    <Command.Group className="docs-search__group" heading={t.search.browse}>
      {plugins.map((plugin) => (
        <Command.Item
          key={plugin.slug}
          className="docs-search__item"
          value={plugin.slug}
          onSelect={() => select(pagePath(lang, `plugins/${plugin.slug}`))}
        >
          <Package className="docs-search__icon" aria-hidden="true" />
          <span className="docs-search__body">
            <span className="docs-search__trail">
              {t.categoryNames[plugin.category]} · v{plugin.version} · {t.layerShort(plugin.layer)}
            </span>
            <span className="docs-search__title">{plugin.copy[lang].title}</span>
            <span className="docs-search__snippet">{plugin.copy[lang].summary}</span>
          </span>
        </Command.Item>
      ))}
    </Command.Group>
  );
}

/**
 * Plugin search modal reusing the docs search visual language (Radix Dialog + cmdk + MiniSearch).
 */
export function PluginsSearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useCopy(pluginsCopy).search;
  const lang = useLang();
  const [query, setQuery] = useState('');
  const { status, hits, load } = usePluginsSearch(lang, query);
  const returnFocus = useRef<Element | null>(null);
  const typed = query.trim() !== '';
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const select: Select = (href) => {
    if (href !== pathname) returnFocus.current = null;
    onOpenChange(false);
    setQuery('');
    void navigate(href);
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setQuery('');
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="docs-search__overlay" />
        <Dialog.Content
          className="docs-search"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            returnFocus.current = document.activeElement;
            load();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus();
          }}
        >
          <Dialog.Title className="sr-only">{t.title}</Dialog.Title>
          <Command className="docs-search__command" label={t.title} shouldFilter={false} loop>
            <div className="docs-search__field">
              <Search className="docs-search__field-icon" aria-hidden="true" />
              <Command.Input
                className="docs-search__input"
                value={query}
                onValueChange={setQuery}
                placeholder={t.open}
              />
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="btn-plain btn-icon docs-search__close"
                  aria-label={t.close}
                >
                  <X aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <ScrollArea>
              <Command.List className="docs-search__list">
                {!typed ? <Browse select={select} /> : null}
                {typed && status === 'loading' ? (
                  <Command.Loading className="docs-search__status">{t.loading}</Command.Loading>
                ) : null}
                {typed && status === 'failed' ? (
                  <p className="docs-search__status">{t.failed}</p>
                ) : null}
                {typed && status === 'ready' && hits.length === 0 ? (
                  <p className="docs-search__status">{t.empty(query.trim())}</p>
                ) : null}
                {typed
                  ? hits.map((hit) => <HitItem key={hit.record.id} hit={hit} select={select} />)
                  : null}
              </Command.List>
            </ScrollArea>
            <p className="sr-only" aria-live="polite">
              {typed && status === 'ready' ? t.count(hits.length) : ''}
            </p>
            <footer className="docs-search__keys legend" aria-hidden="true">
              <span>
                <kbd className="docs-search__kbd">↑</kbd>
                <kbd className="docs-search__kbd">↓</kbd> {t.move}
              </span>
              <span>
                <kbd className="docs-search__kbd">↵</kbd> {t.select}
              </span>
              <span>
                <kbd className="docs-search__kbd">esc</kbd> {t.dismiss}
              </span>
            </footer>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
