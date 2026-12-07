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
