import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { reactRouter } from '@react-router/dev/vite';
import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite';
import { blogContent } from './blog-content.ts';
import { windowsReleaseSnapshot } from './download-snapshot.ts';
import { docsContent } from './docs-content.ts';
import { normalizeAssetBase, websiteMediaAssets } from './media-assets.ts';
import { pluginsContent } from './plugins-content.ts';
import { handleGitHubStarsRequest } from './src/lib/github-stars.ts';

/**
 * Serves the blog's CMS (`admin/index.html`) at `/admin/` on the dev server, whose requests the
 * router answers otherwise; Vite still transforms the page, so its own module script loads.
 */
function devCms(): Plugin {
  return {
    name: 'atd-dev-cms',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0];
        if (path !== '/admin' && path !== '/admin/') {
          next();
          return;
        }
        const page = readFileSync(resolve(server.config.root, 'admin/index.html'), 'utf8');
        void server
          .transformIndexHtml('/admin/', page, request.originalUrl)
          .then((html) => {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(html);
          })
          .catch(next);
      });
    },
  };
}

/**
 * Serves each prerendered page at its clean URL (`/blog/atd-0-10-6` → `blog/atd-0-10-6/index.html`)
 * and responds with the built `404.html` on unmatched paths, mirroring Vercel's static behavior.
 */
function previewCleanUrls(): Plugin {
  return {
    name: 'atd-preview-clean-urls',
    configurePreviewServer(server) {
      if (process.env.IS_RR_BUILD_REQUEST) return;
      const outDir = resolve(
        server.config.root,
        process.env.ATD_WEBSITE_BUILD_DIR || 'dist',
        'client',
      );
      server.middlewares.use((request, response, next) => {
        const [path = '/', query = ''] = (request.url ?? '/').split('?');
        if (path.startsWith('/api/') || path.startsWith('/downloads/')) {
          next();
          return;
        }
        const page = join(outDir, path, 'index.html');
        if (path !== '/' && !extname(path) && page.startsWith(outDir + sep) && existsSync(page)) {
          request.url = `${path.replace(/\/$/, '')}/index.html${query ? `?${query}` : ''}`;
          next();
          return;
        }
        const directFile = join(outDir, path.replace(/^\/+/, ''));
        const isExistingAsset =
          path === '/' || (directFile.startsWith(outDir + sep) && existsSync(directFile));
        if (isExistingAsset && path.endsWith('.tgz')) {
          response.setHeader('Content-Type', 'application/gzip');
        }
        if (!isExistingAsset && !extname(path)) {
          const notFound = join(outDir, '404.html');
          if (existsSync(notFound)) {
            response.statusCode = 404;
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(readFileSync(notFound, 'utf8'));
            return;
          }
        }
        next();
      });
    },
  };
}

/** Serves download manifests from the page's origin locally, as the `vercel.json` rewrite does live. */
const downloadManifests = {
  '/downloads/latest.json': {
    target: 'https://downloads.atd.best',
    changeOrigin: true,
    rewrite: () => '/latest.json',
  },
  '/downloads/debug.json': {
    target: 'https://downloads.atd.best',
    changeOrigin: true,
    rewrite: () => '/debug/manifest.json',
  },
  '/downloads/rc.json': {
    target: 'https://downloads.atd.best',
    changeOrigin: true,
    rewrite: () => '/rc.json',
  },
};

function mountGitHubStarsRoute(middlewares: Connect.Server) {
  middlewares.use('/api/github', (request: IncomingMessage, response: ServerResponse, next) => {
    const pathname = request.url?.split('?')[0] ?? '/';
    if (pathname !== '/' && pathname !== '') {
      next();
      return;
    }
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const webRequest = new Request(`http://127.0.0.1/api/github${request.url ?? ''}`, {
      method: request.method ?? 'GET',
      signal: controller.signal,
    });
    void handleGitHubStarsRequest(webRequest, process.env.GITHUB_TOKEN)
      .then(async (webResponse) => {
        response.statusCode = webResponse.status;
        webResponse.headers.forEach((value, key) => response.setHeader(key, value));
        response.end(request.method === 'HEAD' ? undefined : await webResponse.text());
      })
      .catch(next);
  });
}

/**
 * Mirrors Vercel's `/api/github` serverless function on the Vite dev and preview servers so local
 * verification runs the exact same cached handler and response shape.
 */
function githubStarsEndpoint(): Plugin {
  return {
    name: 'atd-github-stars-endpoint',
    configureServer(server) {
      mountGitHubStarsRoute(server.middlewares);
    },
    configurePreviewServer(server) {
      mountGitHubStarsRoute(server.middlewares);
    },
  };
}

/**
 * A static site built by React Router (react-router.config.ts): `react-router build` prerenders
 * every page into `dist/client`, which `vite preview` serves as Vercel does.
 */
export default defineConfig(async ({ mode }) => ({
  define: { __ATD_WINDOWS_RELEASES__: JSON.stringify(await windowsReleaseSnapshot()) },
  plugins: [
    reactRouter(),
    devCms(),
    githubStarsEndpoint(),
    websiteMediaAssets(normalizeAssetBase(loadEnv(mode, process.cwd()).VITE_ASSET_BASE_URL)),
    blogContent(),
    docsContent(),
    pluginsContent(),
    previewCleanUrls(),
  ],
  server: { host: '127.0.0.1', port: 5180, strictPort: true, proxy: downloadManifests },
  preview: { host: '127.0.0.1', port: 4180, strictPort: true, proxy: downloadManifests },
}));
