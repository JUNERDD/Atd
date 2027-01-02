import type {
  ClipboardBridge,
  ClipboardControls,
  ClipboardSettingsBridge,
} from '../client/contract';
import type { CallResult, NativeBridge } from '../native-bridge/client';

function controls<T>(native: NativeBridge, read: () => Promise<T>): ClipboardControls<T> {
  return {
    read,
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
    ...controls(native, () => native.call('clips.preferences', {})),
    open: () => native.call('clips.open', {}),
  };
}

export function nativeClipboard(native: NativeBridge): ClipboardBridge {
  // A warm page usually needs just the most recent copy. Resolve a delta against the
  // exact snapshot we requested it from, even when another read finishes first.
  let latest: CallResult<'clips.state'> | undefined;
  async function read() {
    const base = latest;
    const reply = await native.call('clips.state', base ? { since: base.revision } : {});
    let records = reply.records;
    if (reply.removed) {
      if (!base) throw new Error('Missing clipboard snapshot');
      if (reply.records.length || reply.removed.length) {
        const replaced = new Set(reply.removed);
        for (const item of reply.records) replaced.add(item.id);
        records = [...reply.records, ...base.records.filter((item) => !replaced.has(item.id))];
      } else {
        records = base.records;
      }
    }
    const state = { ...reply, records };
    if (!latest || latest.revision <= state.revision) latest = state;
    return state;
  }
  // The shell can resolve the original field before React mounts or while the page reloads.
  let target: string | undefined;
  const listeners = new Set<(target: string | undefined) => void>();
  native.on('clips.target', (event) => {
    target = event.target;
    for (const listener of listeners) listener(target);
  });
  return {
    ...controls(native, read),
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
