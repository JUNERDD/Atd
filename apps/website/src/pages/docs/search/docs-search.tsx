import { Search } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useCopy } from '../../../i18n/lang';
import { docsCopy } from '../copy';
import { SearchDialog } from './search-dialog';

const OpenSearch = createContext<(() => void) | null>(null);

/** Whether a key press lands where the reader is typing, so `/` stays a character there. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

/**
 * Holds the docs' search on a docs page: the dialog, the keys that open it from anywhere on the
 * page (⌘K or Ctrl+K, which also close it, and `/` outside a field), and the way its triggers
 * open it.
 */
export function DocsSearchProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((current) => !current);
      } else if (!command && event.key === '/' && !isTyping(event.target)) {
        event.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <OpenSearch.Provider value={() => setOpen(true)}>
      {children}
      <SearchDialog open={open} onOpenChange={setOpen} />
    </OpenSearch.Provider>
  );
}

/**
 * A key that looks like a search field and opens the dialog, with the `/` key that also does. It
 * belongs inside a `DocsSearchProvider`; `placement` names where it sits, for its styles.
 */
export function DocsSearchTrigger({ placement }: { placement: 'hub' | 'menu' | 'sidebar' }) {
  const t = useCopy(docsCopy).search;
  const openSearch = useContext(OpenSearch);
  if (!openSearch) throw new Error('DocsSearchTrigger needs a DocsSearchProvider.');
  return (
    <button
      type="button"
      className="docs-search-key"
      data-placement={placement}
      onClick={openSearch}
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K /"
    >
      <Search className="docs-search-key__icon" aria-hidden="true" />
      <span className="docs-search-key__label">{t.open}</span>
      <kbd className="docs-search-key__kbd" aria-hidden="true">
        /
      </kbd>
    </button>
  );
}
