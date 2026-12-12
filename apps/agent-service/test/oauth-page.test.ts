import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mcpOAuthPage } from '../dist/mcp/oauth-page.js';
import { OAUTH_PAGE_CSP, OAUTH_PAGE_STYLE } from '../dist/oauth-page-shell.js';
import { oauthPage } from '../dist/providers/oauth-page.js';

test('plugin OAuth success omits redundant subtitle and unites keychain note and close hint in the bottom bar', () => {
  const html = mcpOAuthPage(
    { kind: 'plugin', name: 'Cloudflare <Suite>', serviceName: 'observability' },
    { status: 'complete' },
    'zh-CN',
  );
  assert.match(html, /^<!doctype html><html lang="zh-CN">/);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /<h1>Cloudflare &lt;Suite&gt; 已连接<\/h1>/);
  assert.doesNotMatch(html, /class="lede"/);
  assert.match(html, /<dl class="has-icons">/);
  assert.match(html, /Cloudflare &lt;Suite&gt; · observability/);
  assert.match(html, /凭据保存在本机 macOS 钥匙串中。/);
  assert.match(html, /class="bottombar-sep"/);
  assert.match(html, /你可以关闭此标签页。/);
  assert.doesNotMatch(html, /<script/i);
});

test('plugin OAuth cancelled and error states show recovery guidance with no card or footer divider', () => {
  const cancelled = mcpOAuthPage({ kind: 'server', name: 'sentry' }, { status: 'cancelled' }, 'en');
  assert.match(cancelled, /<h1>Sign-in cancelled<\/h1>/);
  assert.match(cancelled, /class="lede"/);
  assert.doesNotMatch(cancelled, /<dl/);
  assert.doesNotMatch(cancelled, /class="bottombar-sep"/);
  assert.match(cancelled, /You can close this tab\./);

  const failed = mcpOAuthPage({ kind: 'plugin', name: 'Figma' }, { status: 'error' }, 'zh-CN');
  assert.match(failed, /<h1>未能完成连接<\/h1>/);
  assert.match(failed, /class="lede"/);
  assert.doesNotMatch(failed, /<dl/);
  assert.doesNotMatch(failed, /class="bottombar-sep"/);
});

test('ChatGPT OAuth shares the upgraded shell while preserving limited-plan guidance and usage link', () => {
  const ready = oauthPage(
    { status: 'complete', planEnabled: true, backgroundAllowed: true },
    'zh-CN',
  );
  assert.match(ready, /<h1>ChatGPT 已连接<\/h1>/);
  assert.doesNotMatch(ready, /class="lede"/);
  assert.match(ready, /<dl class="has-icons">/);
  assert.match(ready, /class="bottombar-sep"/);
  assert.match(ready, /href="https:\/\/chatgpt\.com\/settings\/usage"/);

  const limited = oauthPage(
    { status: 'complete', planEnabled: false, backgroundAllowed: false },
    'en',
  );
  assert.match(limited, /<h1>Signed in to ChatGPT<\/h1>/);
  assert.match(limited, /class="lede">Your account is signed in\./);
  assert.match(limited, /class="bottombar-sep"/);

  const failed = oauthPage({ status: 'error' }, 'en');
  assert.match(failed, /<h1>Couldn’t finish connecting<\/h1>/);
  assert.match(failed, /class="lede"/);
  assert.doesNotMatch(failed, /<dl/);
  assert.doesNotMatch(failed, /class="bottombar-sep"/);
  assert.match(failed, /Manage ChatGPT usage/);
});

test('OAuth page CSP hashes the exact inline stylesheet and declares system light/dark support', () => {
  const hash = createHash('sha256').update(OAUTH_PAGE_STYLE).digest('base64');
  assert.equal(
    OAUTH_PAGE_CSP,
    `default-src 'none'; style-src 'sha256-${hash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  );
  assert.match(OAUTH_PAGE_STYLE, /color-scheme:light dark/);
});
