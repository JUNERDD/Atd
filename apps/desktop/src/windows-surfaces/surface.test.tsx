import { act, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import html from '../../windows-overlay.html?raw';
import type { CardMessage, OverlayLabels, OverlayMessage } from './contract.ts';
import { Answer } from './markdown';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function page() {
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
  await import('./markdown');
  await import('./surface');
  return {
    postMessage,
    send: (data: OverlayMessage) => {
      act(() => {
        bridge.dispatchEvent(new MessageEvent('message', { data }));
      });
    },
  };
}

const LABELS: Record<'en' | 'zh-CN', OverlayLabels> = {
  en: {
    moreActions: 'More actions',
    moveMiniPanel: 'Move mini panel',
    original: 'Original',
  },
  'zh-CN': {
    moreActions: '更多操作',
    moveMiniPanel: '拖动迷你面板',
    original: '原文',
  },
};

const base: CardMessage = {
  kind: 'card',
  identity: 'run/answer',
  title: 'Atd',
  generation: 1,
  language: 'en',
  body: '',
  buttons: [],
  working: false,
  labels: LABELS.en,
};

describe('scoped Windows surface', () => {
  it('renders structural Markdown while links, images, HTML and frames remain inert', () => {
    const { container } = render(
      <Answer
        text={
          '# Notes\n\n- **Ready**\n\n```js\nanswer()\n```\n\n[Go](https://example.invalid) ![image](https://example.invalid/image)\n\n<iframe src="https://example.invalid"></iframe>'
        }
      />,
    );
    expect(container.querySelector('h1')?.textContent).toBe('Notes');
    expect(container.querySelector('li strong')?.textContent).toBe('Ready');
    expect(container.querySelector('pre code')?.textContent).toContain('answer()');
    expect(container.querySelector('a, img, iframe, script')).toBeNull();
  });

  it('appends a 32 KiB update only to the current answer and rejects a stale chunk', async () => {
    const { send } = await page();
    send({ ...base, markdown: true, append: false });
    send({ kind: 'chunk', generation: 1, chunk: '# Findings\n\n', end: false });
    send({ kind: 'chunk', generation: 1, chunk: 'x'.repeat(32 * 1024), end: true });
    send({ ...base, generation: 2, markdown: true, append: true });
    send({ kind: 'chunk', generation: 1, chunk: 'stale', end: true });
    send({ kind: 'chunk', generation: 2, chunk: '\n\n- **Added**', end: true });
    const answer = document.getElementById('answer')!;
    await waitFor(() => expect(answer.querySelector('li strong')?.textContent).toBe('Added'));
    expect(answer.querySelector('p')?.textContent).toHaveLength(32768);
    expect(answer.textContent).not.toContain('stale');
  });

  it.each([
    ['en', 'Replace'],
    ['zh-CN', '替换'],
  ] as const)(
    'keeps the %s primary action outside the narrow footer menu and applies host-supplied labels',
    async (language, label) => {
      const { send } = await page();
      const footer = document.querySelector('footer')!;
      Object.defineProperties(footer, { scrollWidth: { value: 420 }, clientWidth: { value: 180 } });
      const labels = LABELS[language];
      send({
        ...base,
        language,
        labels,
        markdown: true,
        review: { source: 'Before edit', changes: [{ kind: 'insert', text: 'After edit' }] },
        buttons: [{ label: 'Copy' }, { label, primary: true }],
      });
      expect(footer.querySelector('details button')?.textContent).toBe('Copy');
      expect(footer.querySelector('details summary')?.getAttribute('aria-label')).toBe(
        labels.moreActions,
      );
      expect(footer.querySelector(':scope > button[data-primary]')?.textContent).toBe(label);
      expect(document.querySelector('#grip')?.getAttribute('aria-label')).toBe(
        labels.moveMiniPanel,
      );
      expect(document.querySelector('#review details summary')?.textContent).toBe(labels.original);
    },
  );

  it('uses explicit working state instead of identity substring sniffing and respects preferences', async () => {
    const { send } = await page();
    send({ ...base, identity: 'target/working/0', generation: 1, working: false, glow: true });
    expect(document.body.hasAttribute('data-working-glow')).toBe(false);

    send({ ...base, identity: 'target/plain/0', generation: 2, working: true, glow: true });
    expect(document.body.hasAttribute('data-working-glow')).toBe(true);

    send({ kind: 'preferences', generation: 2, preferences: { glow: false, formatAnswer: true } });
    expect(document.body.hasAttribute('data-working-glow')).toBe(false);
  });

  it('applies appearance updates and uses camelCase submitIndex for input cards', async () => {
    const { send } = await page();
    send({
      ...base,
      identity: 'approval-detail',
      generation: 3,
      input: { submitIndex: 0, placeholder: 'Type a reply' },
      buttons: [{ label: 'Reply', primary: true }],
    });
    const reply = document.querySelector<HTMLInputElement>('#reply')!;
    expect(reply.hidden).toBe(false);
    expect(reply.placeholder).toBe('Type a reply');

    send({ kind: 'appearance', generation: 2, appearance: { dark: true, opaque: true } });
    expect(document.body.hasAttribute('data-opaque')).toBe(false);
    send({
      kind: 'appearance',
      generation: 3,
      appearance: { dark: true, opaque: true, edgeSide: 'left' },
    });
    expect(document.body.hasAttribute('data-opaque')).toBe(true);
    expect(document.body.dataset.side).toBe('left');
  });

  it.each([
    ['result-preview', 'en', 'Local transcription is unavailable in this build.'],
    ['result-lightbox', 'en', 'Local transcription is unavailable in this build.'],
    ['result-preview', 'zh-CN', '当前版本没有可用的本地转写引擎。'],
    ['result-lightbox', 'zh-CN', '当前版本没有可用的本地转写引擎。'],
  ] as const)(
    'retains the playing %s video when showing its %s local status',
    async (identity, language, body) => {
      const { send } = await page();
      const before: CardMessage = {
        ...base,
        identity,
        language,
        labels: LABELS[language],
        media: { kind: 'video', zoomPercent: 100 },
      };
      send(before);
      const video = document.querySelector('video')!;
      video.currentTime = 13.25;
      send({ ...before, generation: 2, body });
      expect(document.querySelector('video')).toBe(video);
      expect(video.currentTime).toBe(13.25);
      expect(document.querySelector('#media')?.hasAttribute('hidden')).toBe(false);
      expect(document.querySelector('#content')?.hasAttribute('hidden')).toBe(false);
      expect(document.querySelector('#body')?.textContent).toBe(body);
    },
  );

  it('groups request titles and running tasks into independently named actions', async () => {
    const { send } = await page();
    send({
      ...base,
      identity: 'task-activity',
      buttons: [{ label: 'Approve report' }, { label: 'Draft memo' }],
      groups: [
        {
          title: 'Waiting for you',
          rows: [
            { title: 'Approve report', status: 'Approval', detail: 'Read the report?', index: 0 },
          ],
        },
        {
          title: 'Running',
          rows: [{ title: 'Draft memo', status: 'Working', detail: '', index: 1 }],
        },
      ],
    });
    const rows = within(document.getElementById('groups')!);
    expect(rows.getAllByRole('heading').map((node) => node.textContent)).toEqual([
      'Waiting for you',
      'Running',
    ]);
    expect(rows.getByRole('button', { name: /Approve report.*Read the report/ })).toBeTruthy();
    expect(rows.getByRole('button', { name: /Draft memo/ })).toBeTruthy();
    expect(document.querySelector('footer button')).toBeNull();
  });
});
