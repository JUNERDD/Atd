import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { AppLanguage } from '@atd/agent-contracts';

export type OAuthResultStatus = 'complete' | 'error' | 'cancelled';

export type OAuthRowIcon = 'plugin' | 'server' | 'account' | 'manage' | 'plan' | 'background';

export interface OAuthResultRow {
  icon?: OAuthRowIcon;
  label: string;
  value: string;
}

export interface OAuthResultFooter {
  note?: string;
  hint?: string;
  link?: { href: string; label: string };
}

export interface OAuthResultPageInput {
  language: AppLanguage;
  /** Target name displayed after `Atd / ` in the top bar (HTML-escaped). */
  target: string;
  status: OAuthResultStatus;
  title: string;
  /** Optional supporting copy rendered under the heading; omitted on clean success states. */
  description?: string;
  /** Accessible label for the summary card section when rows are present. */
  detailsLabel?: string;
  rows?: readonly OAuthResultRow[];
  footer: OAuthResultFooter;
}

/** Keeps Atd's monochrome dot-grid identity with system Light/Dark surfaces; zero remote assets or scripts. */
export const OAUTH_PAGE_STYLE = `
:root{color-scheme:light dark;--plate:light-dark(#f2f2f7,#0b0b0c);--surface:light-dark(#ffffff,#1c1c1e);--line-card:light-dark(rgb(0 0 0 / .06),rgb(255 255 255 / .09));--line-tile:light-dark(rgb(0 0 0 / .08),rgb(255 255 255 / .13));--sep:light-dark(rgb(60 60 67 / .13),rgb(255 255 255 / .1));--sep-foot:light-dark(rgb(60 60 67 / .24),rgb(255 255 255 / .2));--label:light-dark(#1d1d1f,#f5f5f7);--label-2:light-dark(#5c5c61,#a1a1a6);--label-3:light-dark(#636366,#98989f);--dot-grid:light-dark(rgb(0 0 0 / .07),rgb(255 255 255 / .09));--dot-off:light-dark(rgb(0 0 0 / .13),rgb(255 255 255 / .12));--shadow-1:light-dark(rgb(0 0 0 / .045),transparent);--shadow-2:light-dark(rgb(0 0 0 / .035),transparent);--tracking-scale:1;--ff-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","Helvetica Neue","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;--lh-title:1.14;--lh-lede:1.55;--lh-row:1.4;--lh-foot:1.5}
:is(:lang(zh),:lang(ja),:lang(ko)){--tracking-scale:0;--lh-title:1.28;--lh-lede:1.7;--lh-row:1.5;--lh-foot:1.6}
*{box-sizing:border-box}
body{margin:0;background-color:var(--plate);background-image:radial-gradient(circle,var(--dot-grid) 1px,transparent 1.5px);background-size:24px 24px;background-position:calc(50% + 12px) 12px;color:var(--label);font:400 1rem/1.5 var(--ff-sans);-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.page{min-height:100dvh;display:grid;grid-template-rows:auto 1fr auto;justify-items:center;row-gap:clamp(2.5rem,5vh,4rem);padding-block-start:max(clamp(1.75rem,3.8vh,2.75rem),env(safe-area-inset-top));padding-block-end:max(clamp(1.75rem,3.8vh,2.75rem),env(safe-area-inset-bottom));padding-inline:max(1.5rem,env(safe-area-inset-left)) max(1.5rem,env(safe-area-inset-right));container:page / inline-size}
.topbar{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:.625rem;font-size:.9375rem;font-weight:600;line-height:1.35;letter-spacing:calc(-.01em * var(--tracking-scale));text-align:center}
.mark{display:grid;place-items:center;width:1.5rem;height:1.5rem;flex:none}
.mark svg,.symbol svg{width:100%;height:100%;display:block}
.slash{color:var(--label-3);font-weight:400}
.target{overflow-wrap:anywhere}
main{align-self:center;width:100%;max-width:37.5rem;padding-block-end:clamp(0rem,2vh,1.5rem);container-type:inline-size}
@media(prefers-reduced-motion:no-preference){main{animation:oauth-enter 420ms cubic-bezier(.22,1,.36,1) both}}
@keyframes oauth-enter{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
.hero{text-align:center}
.symbol{display:grid;place-items:center;width:5.5rem;height:5.5rem;margin:0 auto 2rem;padding:.625rem;border:1px solid var(--line-tile);border-radius:24px;background:var(--surface);box-shadow:0 1px 2px var(--shadow-1),0 8px 24px var(--shadow-2)}
h1{margin:0 0 1rem;font-size:clamp(2rem,4.2vw,2.75rem);line-height:var(--lh-title);font-weight:700;letter-spacing:calc(-.024em * var(--tracking-scale));color:var(--label);text-align:center;text-wrap:balance;overflow-wrap:anywhere}
h1:last-child{margin-block-end:0}
:is(:lang(zh),:lang(ja),:lang(ko)) h1{font-weight:600}
p{margin:0;color:var(--label-2)}
.lede{max-width:34rem;margin-inline:auto;font-size:1.0625rem;line-height:var(--lh-lede);letter-spacing:calc(-.015em * var(--tracking-scale));text-align:center;text-wrap:balance;overflow-wrap:anywhere}
.details{margin-block-start:clamp(2.5rem,5vh,3.25rem)}
dl{margin:0;padding:0;background:var(--surface);border:1px solid var(--line-card);border-radius:26px;box-shadow:0 1px 2px var(--shadow-1),0 10px 30px var(--shadow-2);overflow:hidden}
.row{position:relative;display:flex;align-items:center;justify-content:space-between;gap:.375rem 1.5rem;min-height:4.125rem;padding:1.25rem 1.75rem}
.row+.row::before{content:"";position:absolute;inset-block-start:0;inset-inline-start:1.75rem;inset-inline-end:1.75rem;height:1px;background:var(--sep)}
dl.has-icons .row+.row::before{inset-inline-start:3.875rem}
dt{display:inline-flex;align-items:center;gap:.875rem;flex:none;font-size:1rem;line-height:var(--lh-row);letter-spacing:calc(-.014em * var(--tracking-scale));color:var(--label-2)}
.row-icon{width:1.25rem;height:1.25rem;flex:none;color:var(--label-3)}
dd{margin:0;margin-inline-start:auto;min-width:0;font-size:1rem;line-height:var(--lh-row);font-weight:500;letter-spacing:calc(-.014em * var(--tracking-scale));color:var(--label);text-align:end;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.note-icon{display:inline-block;width:.95em;height:.95em;vertical-align:-.14em;margin-inline-end:.4em}
.bottombar{display:flex;align-items:center;justify-content:center;gap:.5rem 1.125rem;font-size:.875rem;line-height:var(--lh-foot);letter-spacing:calc(-.006em * var(--tracking-scale));color:var(--label-3);text-align:center}
.bottombar-sep{width:1px;height:.85em;flex:none;background:var(--sep-foot)}
:is(:lang(zh),:lang(ja),:lang(ko)) .bottombar-note:not(:last-child){margin-inline-end:-.45em}
a{display:inline-flex;align-items:center;gap:.3em;min-height:2.75rem;padding-inline:.25rem;margin-block:-.625rem;color:var(--label);text-decoration:underline;text-underline-offset:4px;border-radius:10px;transition:opacity 150ms ease}
a:active{opacity:.6}
a:focus-visible{outline:2px solid var(--label);outline-offset:3px}
@media(hover:hover) and (pointer:fine){a:hover{opacity:.78}}
@container page (width <= 36rem){.bottombar{flex-direction:column;gap:.375rem}.bottombar-note:not(:last-child){margin-inline-end:0}.bottombar-sep{display:none}a{margin-block:0}}
@container (width <= 26rem){.symbol{width:4.75rem;height:4.75rem;margin-block-end:1.5rem;border-radius:22px}.details{margin-block-start:2.25rem}dl{border-radius:22px}.row{min-height:3.5rem;padding:1rem 1.25rem;gap:.25rem 1rem}.row+.row::before{inset-inline-start:1.25rem;inset-inline-end:1.25rem}dl.has-icons .row+.row::before{inset-inline-start:3.375rem}dt,dd{font-size:.9375rem}}
@container (width <= 18rem){.row{flex-wrap:wrap;padding-inline:1rem}.row+.row::before{inset-inline-start:1rem;inset-inline-end:1rem}dl.has-icons .row+.row::before{inset-inline-start:3.125rem}dd{margin-inline-start:0;text-align:start;flex-basis:100%}dl.has-icons dd{padding-inline-start:2.125rem}}
@media(prefers-contrast:more){:root{--label-2:var(--label);--label-3:var(--label);--line-card:light-dark(rgb(0 0 0 / .34),rgb(255 255 255 / .38));--line-tile:light-dark(rgb(0 0 0 / .42),rgb(255 255 255 / .48));--sep:light-dark(rgb(0 0 0 / .32),rgb(255 255 255 / .32));--sep-foot:light-dark(rgb(0 0 0 / .48),rgb(255 255 255 / .48))}}
@media(forced-colors:active){body{background-image:none}.symbol,dl{border-color:CanvasText;box-shadow:none}.row+.row::before,.bottombar-sep{background:CanvasText}}
`;

const OAUTH_STYLE_HASH = createHash('sha256').update(OAUTH_PAGE_STYLE).digest('base64');

export const OAUTH_PAGE_CSP = `default-src 'none'; style-src 'sha256-${OAUTH_STYLE_HASH}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

/** Applies the strict no-store, no-script, no-referrer headers shared by browser OAuth callbacks. */
export function applyOAuthPageHeaders(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Content-Security-Policy', OAUTH_PAGE_CSP);
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const ATD_MARK_SVG =
  '<svg width="24" height="24" viewBox="18 18 84 84" fill="currentColor"><path d="M60 60H39A21 21 0 1 1 60 39Z"/><path d="M60 60H81A21 21 0 1 1 60 81Z"/></svg>';

function iconSvg(className: string, strokeWidth: string, body: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

const LOCK_ICON_SVG = iconSvg(
  'note-icon',
  '1.75',
  '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
);

/** Monochrome Lucide row glyphs matching the app's icon set. */
const ROW_ICONS: Record<OAuthRowIcon, string> = {
  plugin: iconSvg(
    'row-icon',
    '1.7',
    '<path d="M12 22v-5"/><path d="M15 8V2"/><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"/><path d="M9 8V2"/>',
  ),
  server: iconSvg(
    'row-icon',
    '1.7',
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  ),
  account: iconSvg(
    'row-icon',
    '1.7',
    '<path d="m16 11 2 2 4-4"/><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>',
  ),
  manage: iconSvg(
    'row-icon',
    '1.7',
    '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
  ),
  plan: iconSvg(
    'row-icon',
    '1.7',
    '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/><path d="M6 14h2"/>',
  ),
  background: iconSvg('row-icon', '1.7', '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
};

/** Renders the shared monochrome dot-matrix OAuth result document; callers supply trusted copy only. */
export function renderOAuthResultPage(input: OAuthResultPageInput): string {
  const complete = input.status === 'complete';
  const title = escapeHtml(input.title);
  const target = escapeHtml(input.target);
  const lede = input.description ? `<p class="lede">${escapeHtml(input.description)}</p>` : '';
  const hasIcons = Boolean(input.rows?.some((row) => row.icon));
  const dlClass = hasIcons ? ' class="has-icons"' : '';
  const detailsAria = input.detailsLabel ? ` aria-label="${escapeHtml(input.detailsLabel)}"` : '';
  const details = input.rows?.length
    ? `<section class="details"${detailsAria}><dl${dlClass}>${input.rows
        .map((row) => {
          const glyph = row.icon ? ROW_ICONS[row.icon] : '';
          return `<div class="row"><dt>${glyph}<span>${escapeHtml(row.label)}</span></dt><dd>${escapeHtml(row.value)}</dd></div>`;
        })
        .join('')}</dl></section>`
    : '';
  const footerItems: string[] = [];
  if (input.footer.note) {
    footerItems.push(
      `<span class="bottombar-note">${LOCK_ICON_SVG}<span>${escapeHtml(input.footer.note)}</span></span>`,
    );
  }
  if (input.footer.hint) footerItems.push(`<span>${escapeHtml(input.footer.hint)}</span>`);
  if (input.footer.link) {
    footerItems.push(
      `<a href="${escapeHtml(input.footer.link.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(input.footer.link.label)}<span aria-hidden="true">↗</span></a>`,
    );
  }
  const footerHtml = footerItems.join('<span class="bottombar-sep" aria-hidden="true"></span>');
  return `<!doctype html><html lang="${input.language}"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>${title} · Atd</title>
  <style>${OAUTH_PAGE_STYLE}</style></head><body><div class="page">
  <header class="topbar"><span class="mark" aria-hidden="true">${ATD_MARK_SVG}</span><span>Atd</span><span class="slash" aria-hidden="true">/</span><span class="target">${target}</span></header>
  <main><section class="hero"><div class="symbol" aria-hidden="true">${statusDots(complete)}</div><h1>${title}</h1>${lede}</section>${details}</main>
  <footer class="bottombar">${footerHtml}</footer>
  </div></body></html>`;
}

/** The site's LED board idiom, with a static check or cross for reduced-motion parity. */
function statusDots(complete: boolean): string {
  const check = new Set(['2,5', '3,6', '4,7', '5,6', '6,5', '7,4', '8,3']);
  const dots = Array.from({ length: 121 }, (_, index) => {
    const x = index % 11;
    const y = Math.floor(index / 11);
    const lit = complete ? check.has(`${x},${y}`) : x >= 3 && x <= 7 && (x === y || x + y === 10);
    return `<circle cx="${4 + x * 8}" cy="${4 + y * 8}" r="${lit ? 2.5 : 1}" fill="${lit ? 'var(--label)' : 'var(--dot-off)'}"/>`;
  }).join('');
  return `<svg width="68" height="68" viewBox="0 0 88 88" fill="none">${dots}</svg>`;
}
