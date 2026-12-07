import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { windowsSurfaceScenarios } from './windows-surfaces-scenarios.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const OVERLAY_ORIGIN = 'https://atd-overlay.invalid';
const OVERLAY_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; media-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'";
const OVERLAY_BUNDLE = {
  '/card': ['text/html', 'windows-overlay.html'],
  '/surface.js': ['application/javascript', 'dist-native/windows-surfaces/surface.js'],
  '/surface.css': ['text/css', 'src/windows-surfaces/surface.css'],
  '/markdown.js': ['application/javascript', 'dist-native/windows-surfaces/markdown.js'],
};

async function loadPlaywright() {
  const explicit = process.env.PLAYWRIGHT_CORE_PATH;
  const specifier = explicit ? pathToFileURL(path.resolve(explicit)).href : 'playwright-core';
  try {
    return await import(specifier);
  } catch (cause) {
    throw new Error(
      explicit
        ? `Could not load playwright-core from PLAYWRIGHT_CORE_PATH (${explicit}).`
        : 'Could not resolve playwright-core. Install playwright-core or set PLAYWRIGHT_CORE_PATH to its module entry.',
      { cause },
    );
  }
}

async function runWithOverlayHarness(browser, output, scenario) {
  const context = await browser.newContext({
    offline: true,
    viewport: { width: 322, height: 265 },
  });
  const blocked = [];
  const errors = [];
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === OVERLAY_ORIGIN && url.pathname === '/media') {
        await route.fulfill({ status: 204 });
        return;
      }
      const asset = url.origin === OVERLAY_ORIGIN && OVERLAY_BUNDLE[url.pathname];
      if (!asset) {
        blocked.push(url.pathname);
        await route.abort();
        return;
      }
      await route.fulfill({
        contentType: asset[0],
        body: await readFile(path.join(desktop, asset[1])),
        headers: { 'Content-Security-Policy': OVERLAY_CSP },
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
    await page.goto(`${OVERLAY_ORIGIN}/card`);
    await page.waitForFunction(() => window.chrome.webview.events.some((event) => event.ready));
    const post = (payload) =>
      page.evaluate(
        (data) => window.chrome.webview.dispatchEvent(new MessageEvent('message', { data })),
        payload,
      );
    const capture = async (name) => {
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      if (output) await page.screenshot({ path: path.join(output, `${name}.png`) });
    };
    const bounds = async (locator) => {
      const box = await locator.boundingBox();
      assert(
        box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 322 && box.y + box.height <= 265,
      );
    };
    await scenario({
      context,
      page,
      origin: OVERLAY_ORIGIN,
      errors,
      blocked,
      post,
      capture,
      bounds,
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
  } finally {
    await context.close();
  }
}

const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
const { chromium } = await loadPlaywright();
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
  for (const scenario of windowsSurfaceScenarios) {
    await runWithOverlayHarness(browser, output, scenario);
  }
  console.log('11 isolated Chromium surface scenarios passed. No external requests.');
} finally {
  await browser.close();
}
