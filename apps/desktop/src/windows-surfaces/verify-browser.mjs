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
  await page.setViewportSize({ width: 48, height: 164 });
  await post({
    ...card,
    identity: 'mini-panel',
    generation: 3,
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
  assert.deepEqual(errors, []);
  assert.deepEqual(blocked, []);
  console.log('4 isolated Chromium surface scenarios passed. No external requests.');
} finally {
  await browser.close();
}
