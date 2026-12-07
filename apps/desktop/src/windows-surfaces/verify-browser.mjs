import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../../agent-service/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const origin = 'https://atd-overlay.invalid';
const bundle = {
  '/card': ['text/html', 'windows-overlay.html'],
  '/surface.js': ['application/javascript', 'src/windows-surfaces/surface.js'],
  '/surface.css': ['text/css', 'src/windows-surfaces/surface.css'],
  '/markdown.js': ['application/javascript', 'dist-native/windows-surfaces/markdown.js'],
};
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--disable-background-networking',
    '--disable-component-update',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
});
try {
  const context = await browser.newContext({
    offline: true,
    viewport: { width: 322, height: 265 },
  });
  const blocked = [];
  const errors = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === '/media') {
      await route.fulfill({ status: 204 });
      return;
    }
    const asset = url.origin === origin && bundle[url.pathname];
    if (!asset) {
      blocked.push(url.pathname);
      await route.abort();
      return;
    }
    await route.fulfill({
      contentType: asset[0],
      body: await readFile(path.join(desktop, asset[1])),
      headers: {
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; media-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'",
      },
    });
  });
  await context.addInitScript(() => {
    const events = [];
    Object.defineProperty(window.chrome, 'webview', {
      value: Object.assign(new EventTarget(), {
        events,
        postMessage: (message) => events.push(message),
      }),
    });
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin + '/card');
  await page.waitForFunction(() => window.chrome.webview.events.some((event) => event.ready));
  const card = {
    identity: 'result-14/answer',
    language: 'en',
    generation: 1,
    title: 'Summarize',
    body: '',
  };
  const post = (payload) =>
    page.evaluate(
      (data) => window.chrome.webview.dispatchEvent(new MessageEvent('message', { data })),
      payload,
    );
  const capture = async (name) => {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    if (output) await page.screenshot({ path: path.join(output, name + '.png') });
  };
  const bounds = async (button) => {
    const box = await button.boundingBox();
    assert(
      box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 322 && box.y + box.height <= 265,
    );
  };
  for (const [language, primary] of [
    ['en', 'Replace in document'],
    ['zh-CN', '替换文档选区'],
  ]) {
    await post({
      ...card,
      language,
      title: language === 'en' ? 'Summarize' : '生成摘要',
      markdown: true,
      buttons: [
        { label: 'Previous version' },
        { label: 'Open in Atd' },
        { label: 'Copy answer' },
        { label: primary, primary: true },
      ],
    });
    const english = language === 'en';
    const sentence = english
      ? 'The review group approved the selected changes. '
      : '审阅小组已核对所选变更。';
    const size = Buffer.byteLength(sentence);
    const transcript = sentence
      .repeat(Math.floor(32768 / size))
      .padEnd(Math.floor(32768 / size) * sentence.length + (32768 % size), '.');
    await post({ generation: 1, chunk: transcript, end: false });
    await post({
      generation: 1,
      chunk: english
        ? '\n\n## Review notes\n\n- **Approved** for the next release.\n\n```text\nDraft 4 · Reviewed\n```'
        : '\n\n## 审阅记录\n\n- **已确认**所选变更。\n\n```text\n草案 4 · 已审阅\n```',
      end: true,
    });
    await page
      .locator('#answer li strong')
      .waitFor({ state: 'attached', timeout: 6000 })
      .catch(async (cause) => {
        const state = await page.locator('#answer').evaluate((node) => ({
          ready: node.dataset.ready,
          hidden: node.hidden,
          html: node.innerHTML.slice(0, 100),
        }));
        throw new Error(JSON.stringify({ state, errors, blocked }), { cause });
      });
    assert.equal(
      await page
        .locator('#answer p')
        .first()
        .evaluate((p) => new TextEncoder().encode(p.textContent).length),
      32768,
    );
    const action = page.getByRole('button', { name: primary, exact: true });
    await bounds(action);
    await bounds(page.locator('header'));
    assert.equal(await page.locator('footer details button').count(), 3);
    await bounds(page.locator('footer summary'));
    await action.click();
    assert(
      await page.evaluate(() =>
        window.chrome.webview.events.some((event) => event.generation === 1 && event.index === 3),
      ),
    );
    await capture('island-' + language);
  }
  await post({
    ...card,
    identity: 'activity',
    generation: 2,
    title: 'Task activity',
    buttons: [{ label: 'Review' }, { label: 'Draft' }],
    groups: [
      {
        title: 'Waiting for you',
        rows: [{ title: 'Review', detail: 'Approve changes?', status: 'Approval', index: 0 }],
      },
      { title: 'Running', rows: [{ title: 'Draft', detail: '', status: 'In progress', index: 1 }] },
    ],
  });
  assert.equal(await page.locator('#groups button').count(), 2);
  await page.getByRole('button', { name: /Review.*Approve changes/ }).click();
  await capture('tasks');
  const approval = {
    ...card,
    identity: 'task-activity-detail',
    generation: 3,
    body: 'Approval details\n' + 'Verify one synthetic change.\n'.repeat(72),
    input: { submit_index: 0, placeholder: 'Type a reply' },
    buttons: [{ label: 'Reply', primary: true }],
  };
  await post(approval);
  await capture('approval');
  assert(await page.locator('#content').evaluate((node) => node.scrollHeight > node.clientHeight));
  assert.equal(await page.locator('#content').evaluate((node) => node.scrollTop), 0);
  await page.locator('#reply').fill('Draft reply');
  await page.locator('#reply').evaluate((node) => {
    window.overlayFixtureInput = node;
    node.focus();
    node.setSelectionRange(1, 4);
  });
  await post({ generation: 2, appearance: { dark: true, opaque: true } });
  assert.equal(await page.locator('body[data-opaque]').count(), 0);
  await post({ generation: 3, appearance: { dark: true, opaque: true } });
  assert.equal(await page.locator('body[data-opaque]').count(), 1);
  assert(
    await page
      .locator('#reply')
      .evaluate(
        (node) =>
          node === window.overlayFixtureInput &&
          node === document.activeElement &&
          node.value === 'Draft reply' &&
          node.selectionStart === 1 &&
          node.selectionEnd === 4,
      ),
  );
  assert.equal(await page.locator('#content').evaluate((node) => node.scrollTop), 0);

  await post({
    ...card,
    identity: 'result-lightbox',
    generation: 4,
    media: { kind: 'video', zoomPercent: 100 },
    buttons: [{ label: 'Close', dismiss: true }],
  });
  await page.locator('video').evaluate(async (video) => {
    const canvas = document.createElement('canvas');
    const painter = canvas.getContext('2d');
    const stream = canvas.captureStream(24);
    const timer = setInterval(() => {
      painter.fillStyle = '#395acb';
      painter.fillRect(0, 0, canvas.width, canvas.height);
    }, 30);
    video.removeAttribute('src');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    window.overlayFixtureVideo = { video, stream, timer };
  });
  await page.waitForFunction(() => window.overlayFixtureVideo.video.currentTime > 0);
  await post({ generation: 4, appearance: { dark: true, opaque: true } });
  await page.setViewportSize({ width: 360, height: 265 });
  assert(
    await page.locator('video').evaluate((node) => {
      const { video, stream, timer } = window.overlayFixtureVideo;
      const retained =
        node === video && node.srcObject === stream && !node.paused && node.currentTime > 0;
      clearInterval(timer);
      stream.getTracks().forEach((track) => track.stop());
      return retained;
    }),
  );

  const streamCard = {
    ...card,
    identity: 'incremental-answer',
    generation: 5,
    markdown: true,
    buttons: [{ label: 'Close', dismiss: true }],
  };
  const paragraphs = '\n\n' + 'A visible synthetic answer paragraph.\n\n'.repeat(48);
  await post(streamCard);
  await post({ generation: 5, chunk: paragraphs, end: true });
  await page.waitForFunction(() => document.querySelectorAll('#answer p').length === 48);
  await capture('stream-start');
  assert.equal(await page.locator('#content').evaluate((node) => node.scrollTop), 0);
  const scroll = () =>
    page
      .locator('#content')
      .evaluate((node) => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }));
  await page.locator('#content').evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await post({ ...streamCard, generation: 6, append: true });
  await post({ generation: 6, chunk: paragraphs, end: true });
  await page.waitForFunction(() => document.querySelectorAll('#answer p').length === 96);
  await capture('stream-follow');
  let position = await scroll();
  assert(Math.abs(position.max - position.top) < 2);
  await page.locator('#content').evaluate((node) => {
    node.scrollTop = 0;
  });
  await post({ ...streamCard, generation: 7, append: true });
  await post({ generation: 7, chunk: paragraphs, end: true });
  await page.waitForFunction(() => document.querySelectorAll('#answer p').length === 144);
  await capture('stream-no-follow');
  position = await scroll();
  assert.equal(position.top, 0);

  await post({
    ...card,
    identity: 'capture-answer-fixture',
    generation: 12,
    markdown: true,
    buttons: [{ label: 'Stop', primary: true }],
  });
  await post({ generation: 12, chunk: '## A result\n\n**selected**', end: true });
  await page.locator('#answer strong').waitFor();
  await post({ generation: 12, preferences: { glow: false, formatAnswer: false } });
  await page.locator('#answer .plain-answer').waitFor();
  assert.equal(
    await page.locator('#answer .plain-answer').innerText(),
    '## A result\n\n**selected**',
  );
  await post({ generation: 12, preferences: { glow: true, formatAnswer: true } });
  await page.locator('#answer strong').waitFor();
  await post({
    ...card,
    identity: 'fixture/working/0',
    generation: 13,
    title: 'Reading',
    buttons: [],
  });
  assert.equal(
    await page.locator('#title').evaluate((node) => getComputedStyle(node).animationName),
    'working-shimmer',
  );
  await post({ generation: 13, preferences: { glow: false, formatAnswer: true } });
  assert.equal(
    await page.locator('#title').evaluate((node) => getComputedStyle(node).animationName),
    'none',
  );

  await page.setViewportSize({ width: 48, height: 164 });
  await post({
    ...card,
    identity: 'mini-panel',
    generation: 8,
    title: '',
    edge: true,
    edgeSide: 'right',
    miniMode: 'expanded',
    miniIcons: ['atd', 'new-task', 'screenshot', 'collapse'],
    buttons: ['Open Atd', 'New task', 'Screenshot', 'Collapse'].map((label) => ({ label })),
  });
  assert.equal(await page.locator('footer button svg use').count(), 4);
  const mini = await page.getByRole('button', { name: 'Screenshot', exact: true }).boundingBox();
  assert(mini && mini.x >= 0 && mini.x + mini.width <= 48);
  await capture('mini');
  const miniBackground = () =>
    page.locator('main').evaluate((node) => getComputedStyle(node).backgroundColor);
  assert.equal(await miniBackground(), 'rgba(37, 37, 37, 0.96)');
  await post({ generation: 8, appearance: { dark: false, opaque: true } });
  assert.equal(await miniBackground(), 'rgb(37, 37, 37)');
  await post({ generation: 8, appearance: { dark: false, opaque: false } });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  assert(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches));
  assert(!String(await miniBackground()).startsWith('rgba('));
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'forced-colors', value: 'active' }],
  });
  assert(await page.evaluate(() => matchMedia('(forced-colors: active)').matches));
  assert(!String(await miniBackground()).startsWith('rgba('));
  await capture('mini-contrast');
  await page.setViewportSize({ width: 460, height: 280 });
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    return canvas.toDataURL().split(',')[1];
  });
  for (const [generation, valid] of [
    [14, true],
    [15, false],
  ]) {
    await page.reload();
    await page.waitForFunction(() => window.chrome.webview.events.some((event) => event.ready));
    const { promise: request, resolve: resolveRequest, reject } = Promise.withResolvers();
    const deadline = setTimeout(
      () => reject(new Error('Missing media request for ' + generation)),
      5000,
    );
    const resource = origin + '/media';
    await page.route(resource, (route) => {
      resolveRequest(route);
    });
    await post({
      ...card,
      identity: 'delayed-image-' + generation,
      generation,
      media: { kind: 'image', zoomPercent: 100 },
      buttons: [{ label: 'Close', dismiss: true }],
    });
    const route = await request;
    clearTimeout(deadline);
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    const painted = () =>
      page.evaluate((id) => window.chrome.webview.events.some((e) => e.painted === id), generation);
    assert.equal(await painted(), false);
    await route.fulfill({
      contentType: 'image/png',
      body: valid ? Buffer.from(png, 'base64') : Buffer.from('invalid'),
    });
    await page.waitForFunction(
      ({ id, key }) => window.chrome.webview.events.some((event) => event[key] === id),
      { id: generation, key: valid ? 'painted' : 'mediaFailed' },
    );
    assert.equal(await painted(), valid);
    await page.unroute(resource);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(blocked, []);
  console.log('11 isolated Chromium surface scenarios passed. No external requests.');
} finally {
  await browser.close();
}
