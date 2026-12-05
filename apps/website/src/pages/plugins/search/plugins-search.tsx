import { Search } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useCopy } from '../../../i18n/lang';
import { pluginsCopy } from '../copy';
import { PluginsSearchDialog } from './search-dialog';

const OpenPluginsSearch = createContext<(() => void) | null>(null);

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

/** Provides `⌘K` / `Ctrl+K` / `/` search shortcuts and modal dialog on the plugins pages. */
export function PluginsSearchProvider({ children }: { children: ReactNode }) {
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
    <OpenPluginsSearch.Provider value={() => setOpen(true)}>
      {children}
      <PluginsSearchDialog open={open} onOpenChange={setOpen} />
    </OpenPluginsSearch.Provider>
  );
}

/** Search key button styled identically to the docs hub search key. */
export function PluginsSearchTrigger() {
  const t = useCopy(pluginsCopy).search;
  const openSearch = useContext(OpenPluginsSearch);
  if (!openSearch) throw new Error('PluginsSearchTrigger needs a PluginsSearchProvider.');
  return (
    <button
      type="button"
      className="docs-search-key"
      data-placement="hub"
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
