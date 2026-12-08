import assert from 'node:assert/strict';

export function event() {
  const listeners: ((...args: unknown[]) => void)[] = [];
  return {
    addListener: (listener: (...args: unknown[]) => void) => listeners.push(listener),
    emit: (...args: unknown[]) => listeners.forEach((listener) => listener(...args)),
  };
}

export function contentPort(
  surfaces: { accept(port: unknown): void },
  tab: object,
  documentId: string,
) {
  const messages: any[] = [];
  const onMessage = event();
  const onDisconnect = event();
  surfaces.accept({
    name: 'atd.content',
    sender: { id: 'fixture-extension', frameId: 0, tab, documentId },
    onMessage,
    onDisconnect,
    postMessage: (message: unknown) => messages.push(message),
    disconnect: () => assert.fail('content port rejected'),
  });
  onMessage.emit({ type: 'ready' });
  return {
    messages,
    send: (message: object) => onMessage.emit(message),
    close: () => onDisconnect.emit(),
  };
}

/** A visible, non-editable top-level document whose focus sits outside the tab (e.g. Side Panel). */
export function unfocusedPageDocument(url: string) {
  const body = { getAttribute: () => null } as unknown as HTMLElement;
  return {
    doc: {
      activeElement: body,
      body,
      documentElement: body,
      hasFocus: () => false,
      visibilityState: 'visible' as const,
      designMode: 'off',
    },
    win: { location: { href: url } as Location, frames: { length: 0 } as Window },
  };
}

export function fixtureStorage(session: Record<string, unknown>) {
  return {
    session: {
      get: async (key: string) => ({ [key]: structuredClone(session[key]) }),
      set: async (fields: Record<string, unknown>) =>
        Object.assign(session, structuredClone(fields)),
    },
    local: { remove: async () => {}, set: async () => {} },
  };
}

export function fixtureTabs(url: string) {
  return {
    popup: {
      id: 8,
      openerTabId: 7,
      windowId: 1,
      url: 'https://private.invalid/',
      title: 'Private popup',
    } as chrome.tabs.Tab,
    tab: {
      id: 7,
      windowId: 1,
      url,
      title: 'Stale tab title',
      active: true,
    } as chrome.tabs.Tab,
  };
}
