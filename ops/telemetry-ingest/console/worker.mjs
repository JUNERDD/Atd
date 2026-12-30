import { html, js, css } from '../.build/ui.mjs';
import { authorized } from './auth.mjs';
import { isoDay, shift, span, validRange } from './model.mjs';

const pages = new Set([
  '/',
  '/overview',
  '/activation',
  '/ai',
  '/features',
  '/stability',
  '/feedback',
]);
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

function response(body, status = 200, type = 'text/plain') {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': type + '; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': policy,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    },
  });
}

async function summary(params, db) {
  const from = params.get('from'),
    to = params.get('to');
  if (params.size !== 2 || !validRange({ from, to })) return response('Invalid date range', 400);
  const earliest = shift(isoDay(), -179);
  const requested = shift(to, -Math.max(2 * span(from, to) - 1, 14));
  const start = requested < earliest ? earliest : requested;
  // Totals and coverage must reflect the same D1 snapshot. Never expose the ingestion shards.
  const [counts, health] = await db.batch([
    db
      .prepare(`SELECT day,metric,bucket,SUM(n) AS count FROM totals
      WHERE day BETWEEN ? AND ? GROUP BY day,metric,bucket ORDER BY day,metric,bucket`)
      .bind(start, to),
    db
      .prepare(`SELECT day,SUM(accepted) AS accepted,SUM(duplicates) AS duplicates,
      SUM(legacy) AS legacy FROM health WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day`)
      .bind(start, to),
  ]);
  if (!counts.success || !health.success) throw new Error('Read unavailable');
  return response(
    JSON.stringify({
      from,
      to,
      asOf: new Date().toISOString(),
      rows: counts.results,
      health: health.results,
    }),
    200,
    'application/json',
  );
}

export default {
  async fetch(request, env) {
    if (!(await authorized(request, env))) return response('Forbidden', 403);
    if (request.method !== 'GET') return response('Method not allowed', 405);
    const { pathname, searchParams } = new URL(request.url);
    if (pages.has(pathname)) return response(html, 200, 'text/html');
    if (pathname === '/ui.js') return response(js, 200, 'text/javascript');
    if (pathname === '/ui.css') return response(css, 200, 'text/css');
    if (pathname !== '/api/summary') return response('Not found', 404);
    try {
      return await summary(searchParams, env.DB);
    } catch {
      return response('Daily totals unavailable', 503);
    }
  },
};
