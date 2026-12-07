import assert from 'node:assert/strict';

const LABELS = {
  en: { moreActions: 'More actions', moveMiniPanel: 'Move mini panel', original: 'Original' },
  'zh-CN': { moreActions: '更多操作', moveMiniPanel: '拖动迷你面板', original: '原文' },
};
const BASE = {
  kind: 'card',
  identity: 'result-14/answer',
  language: 'en',
  generation: 1,
  title: 'Summarize',
  body: '',
  working: false,
  labels: LABELS.en,
};
const chunk = (generation, text, end) => ({ kind: 'chunk', generation, chunk: text, end });
const appearance = (generation, dark, opaque) => ({
  kind: 'appearance',
  generation,
  appearance: { dark, opaque },
});
const preferences = (generation, glow, formatAnswer) => ({
  kind: 'preferences',
  generation,
  preferences: { glow, formatAnswer },
});

async function verifyMarkdownIslands({ page, post, capture, bounds, errors, blocked }) {
  for (const [language, primary] of [
    ['en', 'Replace in document'],
    ['zh-CN', '替换文档选区'],
  ]) {
    await post({
      ...BASE,
      language,
      labels: LABELS[language],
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
    await post(chunk(1, transcript, false));
    await post(
      chunk(
        1,
        english
          ? '\n\n## Review notes\n\n- **Approved** for the next release.\n\n```text\nDraft 4 · Reviewed\n```'
          : '\n\n## 审阅记录\n\n- **已确认**所选变更。\n\n```text\n草案 4 · 已审阅\n```',
        true,
      ),
    );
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
    const firstLength = await page
      .locator('#answer p')
      .first()
      .evaluate((p) => new TextEncoder().encode(p.textContent).length);
    assert.equal(firstLength, 32768);
    const action = page.getByRole('button', { name: primary, exact: true });
    await bounds(action);
    await bounds(page.locator('header'));
    assert.equal(await page.locator('footer details button').count(), 3);
    await bounds(page.locator('footer summary'));
    await action.click();
    assert(
      await page.evaluate(() =>
        window.chrome.webview.events.some((e) => e.generation === 1 && e.index === 3),
      ),
    );
    await capture(`island-${language}`);
  }
}

async function verifyActivityAndApproval({ page, post, capture }) {
  await post({
    ...BASE,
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

  await post({
    ...BASE,
    identity: 'task-activity-detail',
    generation: 3,
    body: 'Approval details\n' + 'Verify one synthetic change.\n'.repeat(72),
    input: { submitIndex: 0, placeholder: 'Type a reply' },
    buttons: [{ label: 'Reply', primary: true }],
  });
  await capture('approval');
  const content = page.locator('#content');
  assert(await content.evaluate((node) => node.scrollHeight > node.clientHeight));
  assert.equal(await content.evaluate((node) => node.scrollTop), 0);
  const reply = page.locator('#reply');
  await reply.fill('Draft reply');
  await reply.evaluate((node) => {
    window.overlayFixtureInput = node;
    node.focus();
    node.setSelectionRange(1, 4);
  });
  await post(appearance(2, true, true));
  assert.equal(await page.locator('body[data-opaque]').count(), 0);
  await post(appearance(3, true, true));
  assert.equal(await page.locator('body[data-opaque]').count(), 1);
  assert(
    await reply.evaluate(
      (n) =>
        n === window.overlayFixtureInput &&
        n === document.activeElement &&
        n.value === 'Draft reply' &&
        n.selectionStart === 1 &&
        n.selectionEnd === 4,
    ),
  );
  assert.equal(await content.evaluate((node) => node.scrollTop), 0);
}

async function verifyVideoRetention({ page, post }) {
  await post({
    ...BASE,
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
  await post(appearance(4, true, true));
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
}

async function verifyStreamingScroll({ page, post, capture }) {
  const streamCard = {
    ...BASE,
    identity: 'incremental-answer',
    generation: 5,
    markdown: true,
    buttons: [{ label: 'Close', dismiss: true }],
  };
  const paragraphs = '\n\n' + 'A visible synthetic answer paragraph.\n\n'.repeat(48);
  await post(streamCard);
  await post(chunk(5, paragraphs, true));
  await page.waitForFunction(() => document.querySelectorAll('#answer p').length === 48);
  await capture('stream-start');
  const content = page.locator('#content');
  const scroll = () =>
    content.evaluate((node) => ({
      top: node.scrollTop,
      max: node.scrollHeight - node.clientHeight,
    }));
  assert.equal((await scroll()).top, 0);
  await content.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await post({ ...streamCard, generation: 6, append: true });
  await post(chunk(6, paragraphs, true));
  await page.waitForFunction(() => document.querySelectorAll('#answer p').length === 96);
  await capture('stream-follow');
  let position = await scroll();
  assert(Math.abs(position.max - position.top) < 2);
  await content.evaluate((node) => {
    node.scrollTop = 0;
  });
  await post({ ...streamCard, generation: 7, append: true });
  await post(chunk(7, paragraphs, true));
  await page.waitForFunction(() => document.querySelectorAll('#answer p').length === 144);
  await capture('stream-no-follow');
  assert.equal((await scroll()).top, 0);
}

async function verifyPreferencesAndWorkingShimmer({ page, post }) {
  await post({
    ...BASE,
    identity: 'capture-answer-fixture',
    generation: 12,
    markdown: true,
    buttons: [{ label: 'Stop', primary: true }],
  });
  await post(chunk(12, '## A result\n\n**selected**', true));
  await page.locator('#answer strong').waitFor();
  await post(preferences(12, false, false));
  await page.locator('#answer .plain-answer').waitFor();
  assert.equal(
    await page.locator('#answer .plain-answer').innerText(),
    '## A result\n\n**selected**',
  );
  await post(preferences(12, true, true));
  await page.locator('#answer strong').waitFor();
  await post({
    ...BASE,
    identity: 'fixture/working/0',
    generation: 13,
    title: 'Reading',
    working: true,
    buttons: [],
  });
  const animation = () =>
    page.locator('#title').evaluate((node) => getComputedStyle(node).animationName);
  assert.equal(await animation(), 'working-shimmer');
  await post(preferences(13, false, true));
  assert.equal(await animation(), 'none');
}

async function verifyMiniPanelAndContrast({ context, page, post, capture }) {
  await page.setViewportSize({ width: 48, height: 164 });
  await post({
    ...BASE,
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
  await post(appearance(8, false, true));
  assert.equal(await miniBackground(), 'rgb(37, 37, 37)');
  await post(appearance(8, false, false));
  const cdp = await context.newCDPSession(page);
  for (const [name, value] of [
    ['prefers-reduced-transparency', 'reduce'],
    ['forced-colors', 'active'],
  ]) {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name, value }] });
    assert(await page.evaluate((query) => matchMedia(query).matches, `(${name}: ${value})`));
    assert(!String(await miniBackground()).startsWith('rgba('));
  }
  await capture('mini-contrast');
}

async function verifyDelayedImageMedia({ page, origin, post }) {
  await page.setViewportSize({ width: 460, height: 280 });
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    return canvas.toDataURL().split(',')[1];
  });
  const resource = `${origin}/media`;
  for (const [generation, valid] of [
    [14, true],
    [15, false],
  ]) {
    await page.reload();
    await page.waitForFunction(() => window.chrome.webview.events.some((event) => event.ready));
    const { promise: request, resolve: resolveRequest, reject } = Promise.withResolvers();
    const deadline = setTimeout(() => reject(new Error(`Missing media for ${generation}`)), 5000);
    await page.route(resource, resolveRequest);
    await post({
      ...BASE,
      identity: `delayed-image-${generation}`,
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
}

export const windowsSurfaceScenarios = [
  verifyMarkdownIslands,
  verifyActivityAndApproval,
  verifyVideoRetention,
  verifyStreamingScroll,
  verifyPreferencesAndWorkingShimmer,
  verifyMiniPanelAndContrast,
  verifyDelayedImageMedia,
];
