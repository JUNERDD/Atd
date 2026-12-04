const definePlugin = (definition) =>
  Object.defineProperty({ ...definition }, Symbol.for('atd.definePlugin'), { value: true });

const STORAGE_KEY = 'snippets';
const MAX_SNIPPETS = 100;
const MAX_KEYWORD_CHUNKS = 16;
const MAX_KEYWORD_LENGTH = 256;

function readSnippets(atd) {
  const stored = atd.storage.kv.get(STORAGE_KEY);
  return Array.isArray(stored) ? stored.slice(0, MAX_SNIPPETS) : [];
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

function snippetKeywords(text) {
  const normalized = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return undefined;
  const chunks = [];
  let offset = 0;
  while (offset < normalized.length && chunks.length < MAX_KEYWORD_CHUNKS) {
    if (normalized.length - offset <= MAX_KEYWORD_LENGTH) {
      chunks.push(normalized.slice(offset));
      break;
    }
    let end = offset + MAX_KEYWORD_LENGTH;
    const space = normalized.lastIndexOf(' ', end);
    if (space > offset) {
      end = space;
    } else {
      const code = normalized.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    const chunk = normalized.slice(offset, end).trim();
    if (chunk) chunks.push(chunk);
    offset = end;
    while (offset < normalized.length && normalized[offset] === ' ') offset += 1;
  }
  return chunks.length > 0 ? chunks : undefined;
}

function snippetItem(snippet, atd) {
  const text = typeof snippet?.text === 'string' ? snippet.text : '';
  const firstLine = (text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? text).trim();
  const keywords = snippetKeywords(text);
  return {
    id: snippet.id,
    title: (firstLine || String(snippet.id)).slice(0, 120),
    ...(snippet.savedAt ? { subtitle: snippet.savedAt.slice(0, 10) } : {}),
    ...(keywords ? { keywords } : {}),
    actions: [
      { kind: 'copy', title: atd.t('action.copy'), text },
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
      return snippetTree(readSnippets(atd), atd);
    },
  },
});
