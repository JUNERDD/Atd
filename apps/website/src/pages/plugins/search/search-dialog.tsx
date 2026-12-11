import { Command } from 'cmdk';
import { Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useState } from 'react';
import { plugins } from 'virtual:atd-plugins';
import { useCopy, useLang } from '../../../i18n/lang';
import { pagePath } from '../../../i18n/routes';
import { ScrollArea } from '../../../ui/scroll-area';
import { SearchResultItem } from '../../docs/search/result-item';
import { useSearchDialogClose } from '../../docs/search/use-dialog-close';
import { pluginsCopy } from '../copy';
import { PluginPreviewMark } from '../plugin-preview-mark';
import type { PluginSearchHit } from './engine';
import { usePluginsSearch } from './use-plugins-search';
import '../../docs/search/search.css';

type Select = (href: string) => void;

const iconsBySlug = new Map(plugins.map(({ slug, icon }) => [slug, icon]));

function HitItem({ hit, select }: { hit: PluginSearchHit; select: Select }) {
  const t = useCopy(pluginsCopy);
  const { record, snippet } = hit;
  return (
    <SearchResultItem
      value={record.id}
      title={record.title}
      context={t.categoryNames[record.category]}
      leading={
        <PluginPreviewMark icon={iconsBySlug.get(record.slug) ?? null} title={record.title} />
      }
      description={snippet}
      onSelect={() => select(hit.href)}
    />
  );
}

function Browse({ select }: { select: Select }) {
  const t = useCopy(pluginsCopy);
  const lang = useLang();
  return (
    <Command.Group className="docs-search__group" heading={t.search.browse}>
      {plugins.map((plugin) => (
        <SearchResultItem
          key={plugin.slug}
          value={plugin.slug}
          title={plugin.copy[lang].title}
          context={t.categoryNames[plugin.category]}
          leading={<PluginPreviewMark icon={plugin.icon} title={plugin.copy[lang].title} />}
          description={plugin.copy[lang].tagline}
          onSelect={() => select(pagePath(lang, `plugins/${plugin.slug}`))}
        />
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
  const typed = query.trim() !== '';
  const { rememberFocus, select, finishClose } = useSearchDialogClose(open, onOpenChange, () =>
    setQuery(''),
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="docs-search__overlay" />
        <Dialog.Content
          className="docs-search"
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            rememberFocus();
            load();
          }}
          onCloseAutoFocus={finishClose}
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
