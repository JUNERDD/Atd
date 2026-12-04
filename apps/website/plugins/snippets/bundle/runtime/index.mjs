const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const STORAGE_KEY = 'snippets';
const MAX_SNIPPETS = 100;

function readSnippets(atd) {
  const stored = atd.storage.kv.get(STORAGE_KEY);
  return Array.isArray(stored) ? stored : [];
}

async function syncStatus(atd, count) {
  try {
    await atd.status.set({
      text: count > 0 ? String(count) : undefined,
      symbol: 'text.quote',
      command: 'show-snippets',
    });
  } catch (error) {
    atd.log.warn('Unable to update snippet status item:', error);
  }
}

function snippetItem(snippet, atd) {
  const firstLine = snippet.text.split(/\r?\n/)[0] ?? snippet.text;
  return {
    id: snippet.id,
    title: firstLine.slice(0, 120),
    subtitle: snippet.savedAt ? snippet.savedAt.slice(0, 10) : undefined,
    actions: [
      { kind: 'copy', title: atd.t('action.copy'), text: snippet.text },
      { kind: 'event', id: 'delete', title: atd.t('action.delete'), destructive: true },
    ],
  };
}

function snippetTree(snippets, atd) {
  if (snippets.length === 0) {
    return {
      kind: 'tree',
      tree: {
        title: atd.t('view.snippets.title'),
        node: {
          type: 'empty',
          title: atd.t('view.empty.title'),
          description: atd.t('view.empty.desc'),
        },
      },
    };
  }
  return {
    kind: 'tree',
    tree: {
      title: atd.t('view.snippets.title'),
      node: {
        type: 'list',
        searchPlaceholder: atd.t('view.search'),
        sections: [{ id: 'all', items: snippets.map((entry) => snippetItem(entry, atd)) }],
      },
    },
  };
}

export default definePlugin({
  commands: {
    async saveSnippet(input, atd) {
      const raw =
        typeof input?.selection === 'string' && input.selection.trim()
          ? input.selection
          : typeof input?.text === 'string'
            ? input.text
            : '';
      const text = raw.trim().slice(0, 2000);
      if (!text) return;
      const entry = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        text,
        savedAt: new Date().toISOString(),
      };
      const snippets = [entry, ...readSnippets(atd)].slice(0, MAX_SNIPPETS);
      atd.storage.kv.set(STORAGE_KEY, snippets);
      atd.views.refresh('snippets');
      await syncStatus(atd, snippets.length);
      await atd.notifications.show({
        title: atd.t('notice.saved'),
        body: text.slice(0, 120),
        tag: 'snippets-save',
      });
    },
  },
  tools: {
    find_snippets(input, atd) {
      const query = typeof input?.query === 'string' ? input.query.trim().toLowerCase() : '';
      const found = readSnippets(atd)
        .filter((entry) => !query || String(entry.text).toLowerCase().includes(query))
        .slice(0, 20);
      return {
        content: [{ type: 'text', text: JSON.stringify(found, null, 2) }],
      };
    },
  },
  views: {
    async snippets(request, atd) {
      const event = request?.event;
      if (event?.type === 'action' && event.action === 'delete' && typeof event.item === 'string') {
        const rest = readSnippets(atd).filter((entry) => entry.id !== event.item);
        atd.storage.kv.set(STORAGE_KEY, rest);
        await syncStatus(atd, rest.length);
        return {
          kind: 'patch',
          ops: [{ op: 'removeItems', ids: [event.item] }],
          toast: { title: atd.t('toast.deleted') },
        };
      }
      const query =
        event?.type === 'load' && typeof event.context?.query === 'string'
          ? event.context.query.trim().toLowerCase()
          : '';
      const all = readSnippets(atd);
      const visible = query
        ? all.filter((entry) => String(entry.text).toLowerCase().includes(query))
        : all;
      return snippetTree(visible, atd);
    },
  },
});
