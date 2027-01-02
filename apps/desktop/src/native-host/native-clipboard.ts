import type {
  ClipboardBridge,
  ClipboardControls,
  ClipboardSettingsBridge,
} from '../client/contract';
import type { NativeBridge } from '../native-bridge/client';

function controls(native: NativeBridge): ClipboardControls {
  return {
    configure: (params) => native.call('clips.configure', params),
    retry: () => native.call('clips.retry', {}),
    clear: () => native.call('clips.clear', {}),
    subscribe(listener) {
      const off = native.on('clips.changed', listener);
      listener();
      return off;
    },
  };
}

export function nativeClipboardSettings(native: NativeBridge): ClipboardSettingsBridge {
  return {
    ...controls(native),
    read: () => native.call('clips.preferences', {}),
    open: () => native.call('clips.open', {}),
  };
}

export function nativeClipboard(native: NativeBridge): ClipboardBridge {
  // The shell can resolve the original field before React mounts or while the page reloads.
  let target: string | undefined;
  const listeners = new Set<(target: string | undefined) => void>();
  native.on('clips.target', (event) => {
    target = event.target;
    for (const listener of listeners) listener(target);
  });
  return {
    ...controls(native),
    read: (params) => native.call('clips.state', params),
    content: (params) => native.call('clips.content', params),
    onTarget(listener) {
      listeners.add(listener);
      listener(target);
      return () => listeners.delete(listener);
    },
    filePreview: (params) => native.call('clips.filePreview', params),
    image: async (id) => (await native.call('clips.image', { id })).image,
    icon: async (params) => (await native.call('clips.icon', params)).image,
    action: (params) => native.call('clips.action', params),
    output: (text, paste) => native.call('clips.output', { text, paste }),
    close: () => native.call('clips.close', {}),
  };
}

/** The panel can still be hydrating when the shell shows it and hands off a record. */
export function clipboardAttachments(native: NativeBridge) {
  let receive: ((text?: string) => void) | undefined;
  const pending: (string | undefined)[] = [];
  native.on('clips.attach', ({ text }) => {
    if (receive) receive(text);
    else pending.push(text);
  });
  return (listener: (text?: string) => void) => {
    receive = listener;
    for (const text of pending.splice(0)) listener(text);
    return () => {
      receive = undefined;
    };
  };
}
