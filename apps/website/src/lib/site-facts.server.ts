import { fetchGitHubStars, GITHUB_STARS_FALLBACK } from './github-stars.ts';

/** Cloudflare Web Analytics' site token: public, it only names the site the beacon reports to. */
const CLOUDFLARE_WEB_ANALYTICS_TOKEN = 'f4cd11a22cbe46f2a97edb78d28184c1';

/**
 * What every page takes from the build, through the root route's loader: the origin its absolute
 * URLs use, the star count the header shows before its live refresh, and the analytics beacon's
 * token, which only production builds carry.
 */
export interface SiteFacts {
  siteUrl: string;
  stars: number;
  analyticsToken: string | null;
}

/**
 * The production origin for canonical, sitemap, RSS and Open Graph URLs. Vercel builds know the
 * project's production domain; `SITE_URL` overrides it, and local builds fall back to preview.
 */
export function siteUrl(): string {
  const explicit = process.env.SITE_URL;
  if (explicit) return explicit.replace(/\/+$/, '');
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return vercel ? `https://${vercel}` : 'http://127.0.0.1:4180';
}

let stars: Promise<number> | undefined;

/** The repository's star count, fetched once per build so every page shows the same snapshot. */
function starSnapshot(): Promise<number> {
  stars ??= fetchGitHubStars({ token: process.env.GITHUB_TOKEN }).then((count) => {
    const snapshot = count ?? GITHUB_STARS_FALLBACK;
    console.log(`stars snapshot: ${snapshot}`);
    return snapshot;
  });
  return stars;
}

/**
 * The facts for the page `request` asks for. The dev server answers on its own origin and skips
 * the star fetch (the header refreshes the count from `/api/github` anyway).
 */
export async function siteFacts(request: Request): Promise<SiteFacts> {
  if (import.meta.env.DEV)
    return {
      siteUrl: new URL(request.url).origin,
      stars: GITHUB_STARS_FALLBACK,
      analyticsToken: null,
    };
  return {
    siteUrl: siteUrl(),
    stars: await starSnapshot(),
    analyticsToken: process.env.VERCEL_ENV === 'production' ? CLOUDFLARE_WEB_ANALYTICS_TOKEN : null,
  };
}
