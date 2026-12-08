import { act, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import html from '../../windows-overlay.html?raw';
import type { CardMessage, OverlayMessage } from './contract.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const base: CardMessage = {
  kind: 'card',
  identity: 'task-activity',
  title: 'Atd',
  generation: 1,
  language: 'en',
  body: '',
  buttons: [],
  working: false,
};

async function mountTestSurface() {
  vi.resetModules();
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  const bridge = new EventTarget();
  const postMessage = vi.fn();
  vi.stubGlobal('chrome', { webview: Object.assign(bridge, { postMessage }) });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callback(0));

  const listeners = new Map<EventTarget, Map<string, EventListener[]>>();
  const recordListeners = (target: EventTarget) => {
    const original = target.addEventListener.bind(target);
    const spy = vi
      .spyOn(target, 'addEventListener')
      .mockImplementation((type, listener, options) => {
        if (typeof listener === 'function') {
          let byType = listeners.get(target);
          if (!byType) {
            byType = new Map();
            listeners.set(target, byType);
          }
          byType.set(type, [...(byType.get(type) ?? []), listener]);
        }
        original(type, listener, options);
      });
    return () => spy.mockRestore();
  };
  const reply = document.querySelector<HTMLInputElement>('#reply')!;
  const restoreDoc = recordListeners(document);
  const restoreReply = recordListeners(reply);
  try {
    await import('./surface');
  } finally {
    restoreDoc();
    restoreReply();
  }

  const dispatchTrusted = (target: EventTarget, event: Event) => {
    const trusted = new Proxy(event, {
      get(original, prop) {
        if (prop === 'isTrusted') return true;
        const value: unknown = Reflect.get(original, prop, original);
        return typeof value === 'function' ? value.bind(original) : value;
      },
    });
    for (const listener of listeners.get(target)?.get(event.type) ?? []) {
      listener.call(target, trusted);
    }
  };

  return {
    postMessage,
    dispatchTrusted,
    send: (data: OverlayMessage) => {
      act(() => {
        bridge.dispatchEvent(new MessageEvent('message', { data }));
      });
    },
  };
}

describe('Windows surface input, focus, and IME interactions', () => {
  it('clears stale reply drafts across shared-identity input -> no-input -> input transitions', async () => {
    const { send } = await mountTestSurface();
    const inputCard: CardMessage = {
      ...base,
      identity: 'task-activity',
      generation: 1,
      input: { submitIndex: 0, placeholder: 'Reply to run A' },
      buttons: [{ label: 'Send', primary: true }],
    };
    send(inputCard);
    const reply = document.querySelector<HTMLInputElement>('#reply')!;
    reply.value = 'Draft for run A';

    // Updating an active input card under the same identity preserves the in-progress draft.
    send({ ...inputCard, generation: 2, body: 'Still waiting' });
    expect(reply.value).toBe('Draft for run A');

    // Hiding the input under the shared identity clears the draft so the next prompt starts empty.
    send({ ...base, identity: 'task-activity', generation: 3, body: 'Working…' });
    expect(reply.hidden).toBe(true);
    expect(reply.value).toBe('');

    send({
      ...inputCard,
      generation: 4,
      input: { submitIndex: 0, placeholder: 'Reply to run B' },
    });
    expect(reply.hidden).toBe(false);
    expect(reply.value).toBe('');
  });

  it('keeps overlay focus across intra-document moves and releases only when leaving the overlay', async () => {
    const { send, postMessage, dispatchTrusted } = await mountTestSurface();
    send({
      ...base,
      identity: 'task-activity',
      generation: 7,
      body: 'Need a reply',
      input: { submitIndex: 0, placeholder: 'Type a reply' },
      buttons: [
        { label: 'Reply', primary: true },
        { label: 'Cancel', dismiss: true },
      ],
    });
    const reply = document.querySelector<HTMLInputElement>('#reply')!;
    const content = document.querySelector<HTMLElement>('#content')!;
    const submit = document.querySelector<HTMLButtonElement>('footer button')!;

    postMessage.mockClear();
    dispatchTrusted(reply, new Event('pointerdown'));
    expect(postMessage).toHaveBeenCalledWith({ generation: 7, focus: true });
    reply.focus();
    postMessage.mockClear();

    fireEvent.focusOut(reply, { relatedTarget: submit });
    submit.focus();
    fireEvent.focusOut(submit, { relatedTarget: content });
    content.focus();
    expect(postMessage).not.toHaveBeenCalled();

    fireEvent.focusOut(content, { relatedTarget: null });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ generation: 7, focus: false });

    // Window blur after focus was already released does not double-post.
    postMessage.mockClear();
    window.dispatchEvent(new FocusEvent('blur'));
    expect(postMessage).not.toHaveBeenCalled();

    // Window blur while the overlay owns focus releases it.
    reply.focus();
    window.dispatchEvent(new FocusEvent('blur'));
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ generation: 7, focus: false });

    // Moving to a no-input card resets focus ownership without emitting a stale release.
    reply.focus();
    postMessage.mockClear();
    send({ ...base, identity: 'task-activity', generation: 8, body: 'Done' });
    fireEvent.focusOut(reply, { relatedTarget: null });
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ focus: false }));
  });

  it('ignores Escape and Enter while an IME composition is active', async () => {
    const { send, postMessage, dispatchTrusted } = await mountTestSurface();
    send({
      ...base,
      identity: 'capture-adjust',
      generation: 9,
      input: { submitIndex: 0, placeholder: 'Adjust' },
      buttons: [
        { label: 'Apply', primary: true },
        { label: 'Close', dismiss: true },
      ],
    });
    const reply = document.querySelector<HTMLInputElement>('#reply')!;
    reply.value = 'zhong';
    postMessage.mockClear();

    // Untrusted keys remain rejected.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(postMessage).not.toHaveBeenCalled();

    // Composing Escape and Enter (both isComposing and keyCode 229) must not dismiss or submit.
    dispatchTrusted(document, new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }));
    dispatchTrusted(document, new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229 }));
    dispatchTrusted(reply, new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    dispatchTrusted(reply, new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 }));
    expect(postMessage).not.toHaveBeenCalled();

    // Once composition ends, trusted Enter and Escape dispatch their actions normally.
    dispatchTrusted(reply, new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(postMessage).toHaveBeenCalledWith({ generation: 9, index: 0, text: 'zhong' });
    dispatchTrusted(document, new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(postMessage).toHaveBeenCalledWith({ generation: 9, index: 1 });
  });
});
