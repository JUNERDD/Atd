import type { Config } from '@react-router/dev/config';
import { NOT_FOUND_PATH, writeSiteFiles } from './scripts/site-files.ts';

/**
 * A static site: every page is prerendered in both languages (`/features`, `/zh/features`) and the
 * browser takes over from there, so links between pages render in place. Nothing runs on a server.
 */
export default {
  appDirectory: 'src',
  buildDirectory: process.env.ATD_WEBSITE_BUILD_DIR || 'dist',
  ssr: false,
  // Each page's route matches both of its addresses through an optional `zh` segment, which the
  // router lists as written; the missing page is prerendered once, for `404.html`.
  prerender: ({ getStaticPaths }) => [
    ...new Set(
      getStaticPaths().flatMap((path) => {
        const english = path.replace(/^\/zh\?/, '');
        return [english || '/', path.replace(/^\/zh\?/, '/zh')];
      }),
    ),
    NOT_FOUND_PATH,
  ],
  buildEnd: ({ reactRouterConfig, viteConfig }) =>
    writeSiteFiles(viteConfig.root, reactRouterConfig.buildDirectory),
} satisfies Config;
