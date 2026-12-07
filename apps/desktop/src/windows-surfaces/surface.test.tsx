import { act, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import html from '../../windows-overlay.html?raw';
import { Answer } from './markdown';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function page() {
  vi.resetModules();
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  const bridge = new EventTarget();
  vi.stubGlobal('chrome', { webview: Object.assign(bridge, { postMessage: vi.fn() }) });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callback(0));
  await import('./markdown');
  const entry = './surface.js';
  await import(entry);
  return (data: Record<string, unknown>) => {
    act(() => {
      bridge.dispatchEvent(new MessageEvent('message', { data }));
    });
  };
}
const base = {
  identity: 'run/answer',
  title: 'Atd',
  generation: 1,
  language: 'en',
  body: '',
  buttons: [],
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
    const send = await page();
    send({ ...base, markdown: true, append: false });
    send({ generation: 1, chunk: '# Findings\n\n', end: false });
    send({ generation: 1, chunk: 'x'.repeat(32 * 1024), end: true });
    send({ ...base, generation: 2, markdown: true, append: true });
    send({ generation: 1, chunk: 'stale', end: true });
    send({ generation: 2, chunk: '\n\n- **Added**', end: true });
    const answer = document.getElementById('answer')!;
    await waitFor(() => expect(answer.querySelector('li strong')?.textContent).toBe('Added'));
    expect(answer.querySelector('p')?.textContent).toHaveLength(32768);
    expect(answer.textContent).not.toContain('stale');
  });

  it.each([
    ['en', 'Replace'],
    ['zh-CN', '替换'],
  ])('keeps the %s primary action outside the narrow footer menu', async (language, label) => {
    const send = await page();
    const footer = document.querySelector('footer')!;
    Object.defineProperties(footer, { scrollWidth: { value: 420 }, clientWidth: { value: 180 } });
    send({
      ...base,
      language,
      markdown: true,
      buttons: [{ label: 'Copy' }, { label, primary: true }],
    });
    expect(footer.querySelector('details button')?.textContent).toBe('Copy');
    expect(footer.querySelector(':scope > button[data-primary]')?.textContent).toBe(label);
  });

  it.each([
    ['result-preview', 'en', 'Local transcription is unavailable in this build.'],
    ['result-lightbox', 'en', 'Local transcription is unavailable in this build.'],
    ['result-preview', 'zh-CN', '当前版本没有可用的本地转写引擎。'],
    ['result-lightbox', 'zh-CN', '当前版本没有可用的本地转写引擎。'],
  ])(
    'retains the playing %s video when showing its %s local status',
    async (identity, language, body) => {
      const send = await page();
      const before = { ...base, identity, language, media: { kind: 'video', zoomPercent: 100 } };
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
    const send = await page();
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
