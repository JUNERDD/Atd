import { Command } from 'cmdk';
import { FileText, Hash, Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useState } from 'react';
import { docs } from 'virtual:atd-docs';
import { DOC_SECTIONS } from '../../../content/docs-sections';
import { useCopy, useLang } from '../../../i18n/lang';
import { pagePath } from '../../../i18n/routes';
import { ScrollArea } from '../../../ui/scroll-area';
import { docsCopy } from '../copy';
import type { DocSearchHit } from './engine';
import { SearchResultItem } from './result-item';
import { useSearchDialogClose } from './use-dialog-close';
import { useDocsSearch } from './use-docs-search';
import './search.css';

/** Goes to a result's page or section. */
type Select = (href: string) => void;

function HitItem({ hit, select }: { hit: DocSearchHit; select: Select }) {
  const { record, snippet } = hit;
  const title = record.heading ?? record.section ?? record.doc;
  const trail = [record.doc, record.heading === null ? null : record.section].filter(Boolean);
  return (
    <SearchResultItem
      value={record.id}
      title={title}
      context={record.anchor === null ? undefined : trail.join(' › ')}
      leading={record.anchor === null ? <FileText /> : <Hash />}
      description={snippet}
      onSelect={() => select(hit.href)}
    />
  );
}

/** Before anything is typed: every doc under its section, a shortcut to any of them. */
function Browse({ select }: { select: Select }) {
  const lang = useLang();
  return DOC_SECTIONS.map((section) => {
    const inSection = docs.filter((doc) => doc.section === section.id);
    if (inSection.length === 0) return null;
    return (
      <Command.Group key={section.id} className="docs-search__group" heading={section.title[lang]}>
        {inSection.map((doc) => (
          <SearchResultItem
            key={doc.slug}
            value={doc.slug}
            title={doc.copy[lang].title}
            leading={<FileText />}
            description={doc.copy[lang].description}
            onSelect={() => select(pagePath(lang, `docs/${doc.slug}`))}
          />
        ))}
      </Command.Group>
    );
  });
}

/**
 * The search across every doc in the page's language: a modal dialog (Radix) holding a command
 * list (cmdk), which owns the field, the arrow keys and Enter; MiniSearch finds and ranks the
 * results, so cmdk's own filtering is off. Empty, it lists every doc; typed, every matching stretch
 * of a doc, its heading and the text around the first match, words found marked.
 */
export function SearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useCopy(docsCopy).search;
  const lang = useLang();
  const [query, setQuery] = useState('');
  const { status, hits, load } = useDocsSearch(lang, query);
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
