# Website Guidelines

These rules extend the root [AGENTS.md](../../AGENTS.md) for the marketing website in `apps/website/`. The root guidelines still apply; for visual work, so does the `atd-design-system` skill.

## Scope And Commands

- The marketing website lives in `apps/website/` (`apps/website/README.md`): a Vite + React static site prerendered per language and deployed by the Vercel project `atd-agent` from `main`. It has its own fixed dark, monochrome design built on the apple-design web kit, not the renderer's shadcn preset, and it is not part of the native app. Its blog (`/blog` and `/zh/blog`, one post per release in English and Chinese) is YAML content under `apps/website/src/content/blog/` with images in `apps/website/public/media/blog/`, edited through a dev-only Git-based CMS (Sveltia CMS, `apps/website/admin/`) whose changes ship through pull requests like any other; the README defines the content contract.
- `pnpm dev:website` serves the marketing website on `127.0.0.1:5180` (only the dev server serves the blog's CMS, at `/admin/`), and `pnpm preview:website` builds it and serves the prerendered pages on `127.0.0.1:4180`, each at its clean URL as Vercel's `cleanUrls` does; both ports are fixed in `apps/website/vite.config.ts`.

## Validation

- For website blog content (a post's YAML or images), run `pnpm --filter @atd/website build`: it validates every post against its schema, across both languages and their images, and fails naming the file.
- Before pushing website media changes under `public/cases/` or `public/summon/`, check that Vercel's Preview and Production environments have all three upload variables: `R2_ASSETS_ACCOUNT_ID`, `R2_ASSETS_ACCESS_KEY_ID` and `R2_ASSETS_SECRET_ACCESS_KEY`. Inspect variable names and targets only, never secret values. `assets:publish` exits successfully when credentials are absent but skips uploading; new media then returns CDN 404s and fails the Vercel build. If automatic upload is unavailable, use the existing authorized Cloudflare login to publish missing content-addressed objects before pushing, preserving each manifest entry's MIME type and immutable `Cache-Control`; never overwrite different bytes at an existing key. Follow the [website media workflow](README.md#domain-and-media-delivery), then require `pnpm --filter @atd/website assets:check --base https://assets.atd.best --origin https://atd.best --full` and a READY Vercel preview before merging the website PR.
