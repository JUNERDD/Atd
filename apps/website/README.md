# Atd website

The marketing site for Atd: a static site built with React Router's framework mode on Vite and
React 19, prerendered once per language, with a WebGL2 dot-matrix hero. English is served at `/` and Simplified Chinese at `/zh`. The blog lives at
`/blog` and `/zh/blog`, one page per post, edited with a Git-based CMS ([Blog](#blog)). The curated
plugin marketplace lives at `/plugins` and `/plugins/<slug>` ([Plugins Marketplace](#plugins-marketplace)).
Developer docs live at `/docs` and `/docs/<slug>`, with search across every doc ([Docs](#docs)). Capability
pages live at `/features` and `/features/<slug>`, and questions at `/faq`, in both languages
([Capability pages, FAQ and search](#capability-pages-faq-and-search)). Support download pages live
at `/debug` and `/zh/debug`.

The look is strictly monochrome, retro-modern and spare, following the system's light or dark appearance
with a persistent override in the footer. The page is one instrument: the hero pairs its main LED display
with a rotating 3D ASCII sculpture and spells out the name, Atd: anything, anytime, anywhere, to do.
Below it come the interfaces, the features and the download, then the footer. Each section is a plain plate
of the faceplate, sized on a 24 px grid and joined to the next by a seam with registration crosses. Each plate
carries one message: a centered heading lit in dots like the hero's word, a short lede, and one demo.

## Commands

Run from the repository root:

| Command                                | Does                                                                |
| -------------------------------------- | ------------------------------------------------------------------- |
| `pnpm dev:website`                     | Dev server on <http://127.0.0.1:5180> (`/zh` for Chinese)           |
| `pnpm preview:website`                 | Builds, then serves `dist/client` on <http://127.0.0.1:4180>        |
| `pnpm --filter @atd/website build`     | Prerenders every page in both languages into `dist/client`          |
| `pnpm --filter @atd/website preview`   | Serves `dist/client` on <http://127.0.0.1:4180>                     |
| `pnpm --filter @atd/website typecheck` | TypeScript                                                          |
| `pnpm --filter @atd/website lint`      | Oxlint, including the repository's 350-line and design-system rules |

`pnpm check` at the root covers the website along with every other package.

## How the build works

`react-router build` builds the client and a server bundle, then prerenders every route that
`react-router.config.ts` lists (`ssr: false`), so the site stays static:

1. `src/routes.ts` gives every page a route matching it in both languages (`/blog`, `/zh/blog`),
   with each post, doc, plugin and capability page a route of its own, so an address the site does not have
   matches only the missing page. The config expands each route into its English and Chinese
   paths and adds `/404`.
2. Each page is rendered through `src/root.tsx`, the document: `<html lang>` attributes, the inline
   scripts that run before first paint (`src/document-scripts.ts`: theme, motion, and the move to
   `/zh` for visitors whose browser prefers Chinese), the head tags from each route's `meta`
   (`src/seo/route-meta.ts`), and, in production builds, the analytics beacon. The root's loader
   runs once per page at build time and carries the build's facts (`src/lib/site-facts.server.ts`:
   origin, GitHub star snapshot, beacon token) into the page's hydration data; a doc's loader does
   the same with its body.
3. Each page is written to `dist/client/<path>/index.html` beside a `.data` file (the loaders'
   results, which the site never fetches: the root never reloads, and a doc reached by a link loads
   its own chunk). `scripts/site-files.ts` then moves the missing page to `dist/client/404.html`,
   deletes the server bundle, and, using `scripts/seo-outputs.ts`, writes `sitemap.xml` (only
   indexable pages, each with `<lastmod>`, `hreflang` alternates and, for posts, their images),
   bilingual RSS 2.0 feeds (`feed.xml` and `zh/feed.xml`) and `robots.txt`; using
   `scripts/llms-outputs.ts`, `scripts/llms-docs.ts` and `scripts/llms-plugins.ts`, dynamic `llms.txt` / `llms-full.txt`.

The pages are complete before any JavaScript runs; the browser hydrates them, and the WebGL hero, the
interactive demos and the interface showcase's timeline only enhance what is already there. Links
between pages then navigate in the page: the nav, the footer and, between docs, the docs list stay
mounted, only the content between them changes, and the router updates the head, restores scroll
on back and forward, moves focus to the content and announces the new title. Canonical and Open
Graph URLs use `SITE_URL` when set, otherwise the Vercel production domain
(`VERCEL_PROJECT_PRODUCTION_URL`). Vercel serves `dist/client` (`vercel.json`).

## Layout

```text
src/
  root.tsx             The document: html attributes, head, pre-paint scripts, beacon, the app
  routes.ts            The route config: one route per page in both languages
  routes/              Route modules: the site's bars (`site.tsx`), the docs' shell
                       (`doc-layout.tsx`), each page kind, and the missing page
  document-scripts.ts  The inline scripts that run before first paint
  head.ts              Renders the head tags: title, description, robots, canonical, hreflang, RSS,
                       Open Graph (and article tags for posts), X cards and the structured data
  seo/page-head.ts     Each page's head facts: copy, visibility, share image and schema.org graph
  structured-data.ts   Shared schema.org nodes (site, author, breadcrumbs) and the home page's app
  seo/*-structured-data.ts  The blog, capability-page, FAQ, docs and plugins graphs
  i18n/                Languages, routes and the `useCopy` hook; each section keeps its own copy.ts
  styles/              apple-kit.css (generated), tokens.css, base.css, motion.css (entrance effects)
  ui/                  Shared section frame (a plate), dot-matrix glyphs, keycap, question items
  lib/                 In-view, active-section, reduced-motion and hydration hooks, press feedback
  motion/              The reveal controller and text effects (decode, type)
  gl/                  The WebGL2 dot-matrix field: power-on, word changes, loupe, ripples
  sections/<name>/     One folder per section: index.tsx, CSS, copy.ts
  pages/<name>/        Other routes: capability hub and pages (`features/`), FAQ, docs (`docs/`,
                       with its search in `docs/search/`), plugins marketplace (`plugins/`, with
                       its search and live demos in `plugins/scene/`), blog, diagnostic downloads
                       (`/debug`), and 404 fallback
  content/             Site facts (links, version), the interface scenes, archived captures, and
                       plugin catalog schemas (`plugins-schema.ts`, `plugins-market-schema.ts`,
                       `plugins-capabilities.ts`)
  content/features/    One module per capability page, the hub's copy, and their types
  content/faq/         The FAQ's page copy and one module per question group
  content/blog/        The blog's posts, one YAML file per language and release (the CMS's)
  content/docs/        The docs, one Markdown file per language and doc; docs-sections.ts lists
                       their sections, docs-schema.ts their types
public/
  cases/               Case clips, earlier interface images, archived recordings (cases/README.md)
  brand/               The Atd mark, resized from packages/ui/src/assets/brands/atd
  media/blog/          Each post's images, one folder per release, served by Vercel
  media/docs/          Each doc's images, one folder per doc, served by Vercel
  site.webmanifest     Web app manifest (name, colors, icons)
admin/                 The blog's and docs' CMS (Sveltia CMS), served only by the dev server
plugins/               Curated marketplace plugins: one folder per slug with `bundle/` and `market.yaml`
plugins-*.ts           Loads, validates, derives, packs and indexes the marketplace bundles as
                       `virtual:atd-plugins*` modules at build time
blog-content.ts        Validates the blog at build time and serves it as virtual:atd-blog
docs-content.ts        Validates the docs at build time and serves them as virtual:atd-docs, each
                       doc's body and each language's search records as chunks of their own
docs-markdown.ts       The docs' Markdown subset, parsed into blocks (editorial-markdown.ts holds
                       the inline subset the blog shares)
docs-highlight.ts      Tokenizes fenced doc code blocks at build time with @pierre/highlights
```

## Section layout

Section headings and introductions share the page's center line, with no category label beside them.
The shared content column grows to 1680 px on wide screens, on the 24 px grid; the interface
showcase, download section and footer follow the same edges. The centered capability grid caps at
1280 px. The download wide
review is `4259:15568`, and the footer wide review is `4259:16030`. Blog posts retain their
1200 px reading layout within the wider site.
Every page with a footer (all but the diagnostic downloads) ends on the app panel's flowing light
(`src/sections/footer/footer-glow.tsx`): the panel's drifting light field rising from the bottom
edge behind the footer, monochrome and seen only through the plate's LED holes (white dots in dark
mode, black in light mode), over a floor of 120 px under the small print. The dots stay dim: the
light peaks at the hero backdrop's brightness (`--glow-level`, which follows
`--ascii-foreground-mix`), so the page closes on the material it opens with. The light powers on as
the hero's display does rather than with the panel's bloom: once a quarter of the band is in view,
it comes up from the bottom edge patch by patch, each patch catching a little bright as it lights,
over about a second and a half; then it flows at 30 frames a second, and stops while it is off
screen or the tab is hidden. Reduced motion shows it still, Increase Contrast at half its level,
and forced colors and print not at all. Its runner loads only near the footer and draws a
WebGL2 buffer of one texel per 16 CSS px (a few kilobytes); the dots are a static perforated sheet
over it, so a frame costs a draw of one or two thousand texels and no repaint. In the design file,
`Website / Site footer` carries the floor and an `Afterglow` band whose masks are a still frame of
the shader, lit in `dot/lit` at `glow/level`, with `glow/veil` of that light between the holes; the
wide review `4259:16030` and `Footer · Afterglow · Review` (`4388:22220`) show it.
From 1100 px, the homepage capabilities form two groups. Each pairs a tall card with two horizontal
cards. Computer use and Runs locally get the tall cards. The cards use two equal columns from
700 px and stack on smaller screens. Headings and descriptions sit at the top left, with the art
below or to the right of the copy.

The six illustrations in [`src/sections/features/art/`](src/sections/features/art/) show dark
interface details with fine grain and restrained highlights. Both site themes render the art in
grayscale on a dark surface. Vite fingerprints the WebP assets, and browsers load them near the
section. The shared Figma sources are `Website / Capability bento` (`5512:41129`) and
`Website / Capability artwork` (`5513:35449`).

Each title link covers its whole card. The destinations are the localized Computer use and Models
pages, plugin catalog, memory guide, and the approval and provider sections of Privacy and control.
The cards use the existing artwork as layers. SVG details share the source images’ coordinate
systems, so update their positions and the CSS crops together if replacing a WebP. The whole scene
stays grayscale. Only the card under a hovering fine pointer plays its 3.2–4 second loop.
As in the desktop brand loader, the layers move out of phase so the whole scene never rests.
Leaving the card restores the original still and cancels the cycle. The next hover starts it
again. Touch, keyboard focus alone and reduced motion keep the still illustration. Keyboard
focus highlights the arrow and outlines the whole card.

On hover with a fine pointer, one subdued highlight follows the pointer across the grid and lights
the nearby card borders, including when the pointer is in a gap. Reduced motion uses a steady
outline on the hovered card. The Figma border states are in `5518:34196`. The shared card set
(`5512:41028`) has Default, Hover and Focus variants, reviewed in `5567:34886`.

## Blog

`/blog` (and `/zh/blog`) lists every post, newest first, as opaque cards (the kit's `card` block,
filled `--ink-2`, never glass): each card is one link showing the post's first image, its release
as a dot-matrix readout, the date, the title and the summary, with a hover fill under a mouse and
no pressed state when clicked. The newest post spans the row and, from
900px, sets its image beside the text; the rest fill as many 340px columns as fit. Each post is its
own page at `/blog/atd-<version with dashes>` (`/blog/atd-0-10-6`; no dots, so Vercel's `cleanUrls`
never reads one as a file extension): a back button, a centered header (release, title, summary,
date), then the contents and the sections. The contents are the sections' titles as plain links on
one track, with the section under the reading line lit (`aria-current="location"`); below 1100px
they sit under the header, from 1100px in a column of their own that stays beside the sections, and
the header aligns with the sections. Each highlight's text and image fill the main column; any
non-empty tail sections (`improvements`, `fixes`, `other`) follow in that order, each in a
full-width card whose items may carry an image, and the page ends with one primary action, the
release's installers on GitHub. A highlight's anchor is its English title in lowercase with dashes
(`#choose-your-panel-background`), the same in both languages; the tail sections use
`#improvements`, `#fixes`, and `#other`.

The nav links to the blog after the home page's sections, marking it current on the list and on
posts; the footer's links and language switch keep the visitor on the page they are reading. From
another page the nav's section links and download key lead back to the home page's sections. A
post's head tags make it an article (`og:type`, `article:published_time`) whose share image is its
first highlight's.

The desktop app's release-note links open the article for its installed stable version, in the
app's language. A stable release therefore requires both articles to be deployed before its
installer or update feeds are published. Verify that `/blog/atd-<version with dashes>` and
`/zh/blog/atd-<version with dashes>` each return HTTP 200 and show the intended version, and
preserve these URLs after publication. A release candidate has no article; the app does not
offer a version-specific release-note link for it.

### Content

The releases are files in this repository, edited with [Sveltia CMS](https://sveltiacms.app), a
Git-based CMS that writes them in place. Each post announces one release and has one YAML file per language
under `src/content/blog/<lang>/`, with the same file name in both:

| Field          | In each language | Holds                                                                                    |
| -------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `version`      | The same         | The released version without a leading `v`, such as `0.10.6`                             |
| `date`         | The same         | The release day, `YYYY-MM-DD`                                                            |
| `title`        | Translated       | The release's headline                                                                   |
| `summary`      | Translated       | One or two sentences under it                                                            |
| `highlights`   | Translated       | `title`, `body` (paragraphs and `- ` / `1. ` lists with inline Markdown), `image`, `alt` |
| `improvements` | Translated       | `text` (one inline Markdown paragraph), and optionally `image` with its `alt`; optional  |
| `fixes`        | Translated       | `text` (one inline Markdown paragraph), and optionally `image` with its `alt`; optional  |
| `other`        | Translated       | `text` (one inline Markdown paragraph), and optionally `image` with its `alt`; optional  |

`highlights[].body` and the tail note fields (`improvements[].text`, `fixes[].text`,
`other[].text`) accept a constrained editorial Markdown subset parsed at build time
(`blog-markdown.ts`): inline `**bold**`, `*italic*`, `` `code` ``, and `[link](url)` (`https://`,
`http://`, `/`, or `#`), plus flat `- ` bulleted and `1. ` numbered lists in `highlights[].body`.
Headings, raw HTML, fenced code blocks, tables, blockquotes, images, task checkboxes, nested
sublists, and unsafe link schemes fail the build; plain-text posts such as `0.10.6` and `0.10.7`
remain valid without edits.

`blog-content.ts` reads them at build time (the client and server builds alike) and fails the
build, naming the file, when a file does not match `src/content/blog-schema.ts`, uses unsupported
Markdown, lacks a language or disagrees on its version, date or item counts across `highlights`,
`improvements`, `fixes`, and `other`, repeats a version, collides on an English highlight anchor
(including `#improvements`, `#fixes`, and `#other`), has a note image without its description (or
the reverse), or references a missing image. It reads
each image's size so the page reserves its box, formats the dates once so prerendered and hydrated
pages agree, and serves the result as `virtual:atd-blog`; neither the validator nor the Markdown
parser reaches the browser. On the dev server, edits reload the page.

Images live in `public/media/blog/<release file name>/`, one per highlight and language, named
`<highlight>.<lang>.webp`. A fix or a small improvement may carry one too, wherever seeing the
change explains it better than the line alone; new features are not the only ones with images.
They are served by Vercel, outside the R2 media pipeline, so a blog edit deploys without an
upload. The 0.10.6 images are 1440 × 900 scenes of the real product UI with hand-drawn notes,
designed in the project design file's `W · Website · Blog · 0.10.6 images` section
(`3663:212419`), English and Chinese side by side, and exported at 1x as WebP (quality 85, the same
setting the CMS applies to uploads).

The 0.10.7 images are in `project/3771:216085`, in the
`W · Website · Blog · 0.10.7 images (2026-11-05)` section. The three scenes explain capture
hints, reading earlier replies, and stopping suggestion preparation, with Chinese and English
editions side by side. They retain the Tahoe Beach Dusk backdrop and use editable product
components with handwritten notes. Export each 1440 × 900 frame at 1x, then encode WebP at
quality 85; keep the localized alt text aligned with the scene.

The 0.11.0 images are in `project/4171:512653`, in the
`W · Website · Blog · 0.11.0 images (2026-11-12)` section (`4171:512654`–`4171:512661`). The four
scenes cover screen recording review and questions, scrolling long screenshots, running commands on
screenshot text, and Markdown in floating result cards, with Chinese and English editions side by
side over Nathan Anderson's _Red sunset on a mountain_ backdrop
([Wikimedia Commons](<https://commons.wikimedia.org/wiki/File:Red_sunset_on_a_mountain_(Unsplash).jpg>),
CC0 1.0 Public Domain) and handwritten notes, exported at 1440 × 900 (1x) as WebP at quality 85.

The 0.11.1 images are in `project/4211:519456`, in the
`W · Website · Blog · 0.11.1 images (2026-11-14)` section (`4211:519457`, `4211:519719`). The scene
covers model credential recovery after certificate updates, with Chinese and English editions side by
side over the same dusk mountain ridge backdrop and handwritten notes, exported at 1440 × 900 (1x) as
WebP at quality 85.

The 0.12.0 images are in `project/4395:320965`, in the
`W · Website · Blog · 0.12.0 images (2026-11-19)` section (`4395:320966`–`4395:320971`). The three
scenes show the alias list and composer switcher, the same annotated selection before and after
pinning, and the support bundle preview open inside Diagnostics. The settings,
switcher and preview layouts follow the production React components rendered with sample data in
each language. Windows, popovers, dialogs and toolbars use one translucent dark fill over a
blurred backdrop. The capture and the pin share a crop of the same frozen desktop, including
the wallpaper visible through the alias window.
Its toolbars use artwork rendered from the AppKit controls at 3×, placed at their native sizes.
The Chinese and English editions use Vincent Guth's _Iceland lake Northern Lights_ backdrop
([Wikimedia Commons](<https://commons.wikimedia.org/wiki/File:Iceland_lake_Northern_Lights_(Unsplash).jpg>),
CC0 1.0 Public Domain) and handwritten notes, exported at 1440 × 900 (1x) as WebP at quality 85.

The 0.12.1 image is in `project/4468:271250`, in the
`W · Website · Blog · 0.12.1 images (2026-11-23)` section (`4468:271308`, `4468:271462`). The scene
shows the task panel with an `App / Toast · Rhea` instance (Kind=Error, Detail=True, Action on)
reporting a file macOS refused to read, its hashed name shortened in the middle and Open System
Settings pointed out by a handwritten note. The panel reuses the 0.12.0 capture at 1.25× with the
current starter commands, over the same _Iceland lake Northern Lights_ backdrop, with Chinese and
English editions side by side, exported at 1440 × 900 (1x) as WebP at quality 85.

The 0.13.0 images are in two sibling sections dated 2026-12-05:
`W · Website · Blog · 0.13.0 images (2026-12-05) · Chrome & Home` (`project/5032:446507`;
Atd for Chrome `5032:446508`–`5032:446509`, home `5032:446510`–`5032:446511`) and
`… · Plugins & Usage` (`project/5034:390539`; plugins `5034:390540`–`5034:390541`, plan usage
`5034:390542`–`5034:390543`), Chinese before English in each pair. The Chrome scene shows a
fictional travel article in Chrome with Atd's in-page ask, a picked table quoted as a chip and
outlined on the page; no Figma components exist for Chrome's window or the extension's ask, so
both are drawn inside the section from the extension's CSS tokens, with the Atd symbol and
connected Lucide icons whose fills are overridden to the ask's `--fg-2` and `--primary-fg` and to
approximations of Chrome's dark toolbar (the kit's icons are filled outlines that default to black). The home scene shows the task panel's three active task cards (waiting with
Review, completed, running) above the commands row. The plugins scene shows the dialog that asks
for a plugin's permissions when it is turned on, over its blurred Extensions page, and the plan
usage scene shows Settings › Models usage lines beside the composer's model menu with its limits
strip. Their backdrop is Antoine Meillet's _Purple night_, Manhattan at blue hour from the Hudson
([Wikimedia Commons](<https://commons.wikimedia.org/wiki/File:Purple_night_(Unsplash).jpg>),
CC0 1.0 Public Domain), uploaded once as a 2880 px JPEG and cropped per scene so the handwritten
notes sit over sky or water rather than the lit skyline (Chinese and English share each crop).
They are exported at 1440 × 900 (1x) as WebP at quality 85.

The 0.13.1 images are in `project/5494:236166`, in the
`W · Website · Blog · 0.13.1 images` section on the Website page (English `5494:236167`,
Chinese `5494:239179`). The scene uses the linked Settings window and marketplace card
variants to show Extensions › Explore with the release catalog's Business and Developer
shelves. The sidebar footer includes the linked Diagnostics button next to About. The window's
translucent dark material blurs the _Purple night_ backdrop
behind it. Both frames export at 1440 × 900 (1x) as WebP at quality 85.

### Design

The pages are designed in the project design file's `Website / Blog · Review · code-backed`
section (`3685:8952`, on the Website page): the list and a post, each at Desktop (English, 1280)
and Compact (Chinese, 320). They are built from `Website / Site nav` (including
`Website / GitHub button`, backed by `Brand / GitHub`), `Website / Site footer`,
`Website / Blog card` (Featured and Standard, with hover and focus), `Website / Post contents` and
its `Website / Post contents link` (default, current and hover, for pointer and touch),
`Website / Post fix` (an optional image), `Website / Plain button` and `Website / Download key`
(an optional trailing arrow). Font sizes that the CSS scales with the viewport come from the
`Website · Type scale` collection, whose Desktop and Compact modes hold the sizes at 1280 and 320.

### Editing with the CMS

1. Run `pnpm dev:website` and open <http://127.0.0.1:5180/admin/> in a Chromium browser (the
   CMS's local mode needs the File System Access API).
2. Choose **Work with Local Repository** and select the repository root. The CMS reads and writes the
   files above in your working tree and never contacts GitHub, so no sign-in is needed.
3. Add or edit a post in both languages, then review the diff and commit it on a branch for a pull
   request, as for any change. `main` accepts only merged pull requests, so the CMS's GitHub sign-in
   options, which would commit straight to it, are not used.

`admin/` holds the CMS's page and its configuration (`config.yml`). Only the dev server serves it:
the build only renders the site's routes, so the CMS never ships. The page loads one
pinned version of the CMS from unpkg; to update it, change the version in `admin/index.html`, open
the admin page and check that it still loads the posts. Keep `admin/config.yml` and
`src/content/blog-schema.ts` in step when the fields change.

The pages' own copy (heading, lede, labels and head tags) is in `src/pages/blog/copy.ts`.

`vite preview` serves each prerendered page at its clean URL, as Vercel does (the
`atd-preview-clean-urls` plugin in `vite.config.ts`), so `/blog/atd-0-10-6` previews the post rather
than the home page's HTML.

## Plugins Marketplace

`/plugins` (and `/zh/plugins`) is the curated plugin catalog for Atd, backed by real Agent Plugins
1.0 bundles under `apps/website/plugins/<slug>/` and updated through pull requests to `main`. Its
pages answer two questions first: what a plugin does for you, and what it looks like at work in Atd.
Every fact about how it is built comes from the bundle itself, so the page never disagrees with what
Atd installs.

### Content contract

Each plugin folder holds a built `bundle/` (from `atd plugin build`'s `.atd/build`, or `plugin/`
directly when declarative-only) and a bilingual `market.yaml`, validated at build time
(`plugins-validate.ts`, schema in `src/content/plugins-market-schema.ts`). `market.yaml` holds only
what the bundle cannot say, including `category` (one of the shelves in
`src/content/plugin-listing.ts` other than `all`), `order`, `updated`, `shelfFeatured` (priority on
multi-page shelves), and `featured` (true for exactly one plugin, the hub's featured card). Each
language supplies a `title`, a one-line `tagline`, a `summary` for search, SEO,
`catalog.json` and `llms.txt`, an `overview`, three or four `uses`, and a `demo`. The demo is a short
scene on one surface (`panel`, `desktop` or `home`) of up to seven steps (a message, the agent's
reply, a tool call, an approval card, a refused call, a command, a notification, a menu bar item or
a list); it is required in both languages unless the bundle contributes a theme, whose palettes the
page previews itself.

`plugins-load.ts` normalizes each bundle with `@atd/plugin-kit` and derives the rest:
`plugins-places.ts` where each part shows up in Atd (task panel, slash menu, home screen, menu bar,
notifications, agent rules and hooks, background triggers, appearance), `plugins-derive.ts` the
settings form, the minimum Atd release and the trust summary (code, permissions, hosts) from the
permission review, and `plugins-themes.ts` each theme's light and dark palette. The capability
tiers and module names the privacy section uses live in `src/content/plugins-capabilities.ts`.

### Build outputs and one-click install

- `plugins-pack.ts` deterministically packs each `bundle/` into npm tarball layout
  (`package/<relative-posix-path>`) with sorted paths, zeroed mtime (`new Date(0)`), mode `0o644`,
  portable headers, and normalized gzip headers (zeroed mtime and Unix OS byte) so macOS and Linux
  emit identical bytes and SHA-512 SRI integrity hashes.
- `scripts/site-files.ts` writes `dist/client/plugins/catalog.json` (version 1) and every immutable
  archive at `dist/client/plugins/packages/<id>-<sha256_16>.tgz`; `plugins-content.ts` serves the
  same endpoints live on `pnpm dev:website`. Vercel caches `/plugins/packages/*` immutably.
- `@atd/plugin-kit` and `typebox` run strictly in Node build modules; the browser receives only
  plain data via `virtual:atd-plugins` (the hub's entries), `virtual:atd-plugin/<slug>` (a detail
  page), lazy `virtual:atd-plugins-search/<lang>`, `virtual:atd-plugin-demos` (the featured demo) and
  `virtual:atd-plugin-themes.css`, the generated stylesheet that gives each
  theme preview its colors. Theme palettes ship only in that stylesheet.
- **Install in Atd** opens `atd://plugins/<slug>` and reveals a fallback: the copyable canonical URL
  (`https://atd.best/plugins/<slug>`) to paste in Settings › Extensions › Add › Install plugin, a
  link to download Atd, and the archive itself. Atd reviews the plugin's permissions before it turns
  on, whichever way it arrives.

### Pages

- The hub shows the dot-lit title, a lede, ⌘K search, category filters with counts, a featured
  plugin with a live demo and direct installation, the filtered list, installation steps and a link
  to the plugin docs. Each catalog card pairs the plugin's mark with its name, tagline, category,
  locations in Atd and trust summary. Clicking the card opens the detail page.
- Each nonempty category links to `/plugins/category/<category>`. Switching shelves starts at the
  first batch. On the All shelf the featured plugin appears above the grid on page one. On its
  category shelf it appears as an ordinary card.
- Load more links to the next batch of up to 24 cards, for example `/plugins/page/2` or
  `/plugins/category/developer/page/2`. Ordinary activation appends the cards in place without
  changing the URL. A direct visit opens just that batch with a Previous page link. The last batch
  has no Load more link. All routes also have a `/zh` edition.
- Only populated batches have routes. Each has a self-referencing canonical URL, language alternates
  and a sitemap entry. Its structured `ItemList` and modification date use the initial cards.
  Categories and individual plugins also have direct links in `llms.txt`.
- A detail page: the hero (shelf, title, tagline, summary, install bar, license, required Atd,
  updated date and trust badges) beside the demo, or a light and dark gallery of each theme; What
  you can do; Where it shows up in Atd; Make it yours (the settings, when there are any); Privacy &
  permissions in plain words, with a collapsed Technical details list (id, version, layer, parts,
  capability operations, hooks, runtime entry, archive size, SHA-512 and source); then more plugins
  from the same shelf first. Recommendations start after the current plugin in catalog order, wrap
  at the end and fill any remaining slots from other categories.
- Catalog and related-plugin cards show the plugin's brand mark alone in their preview. Plugins
  without a mark use initials from their localized name.
- Demos (`src/pages/plugins/scene/`) are HTML and CSS drawn from the demo steps, never images. Each
  command in a panel transcript displays exactly one leading slash. Home launch pills keep the
  authored label. Each step appears in sequence. Screen readers can read the entire scene as text.
  Reduced motion shows it all at once. On the `desktop` surface a list opens in Atd's own
  panel over the desktop, as a status item's command does in Atd. A full scene keeps Atd's default
  500 × 680 pt panel: a longer conversation scrolls inside it and follows its latest step, as Atd's
  transcript does (`scene/use-follow-latest.ts`), and rests at its end under reduced motion.
- The copy lives in `src/pages/plugins/copy.ts`, `detail-copy.ts`, `privacy-copy.ts` and
  `scene/scene-copy.ts`, in English and Chinese, with Atd's own wording for its controls.

### Design

The marketplace pages are designed in `Website / Plugins · Review · code-backed` (`4937:29044`):

- Frames: hub `4937:29081` (Desktop, English) and `4937:29335` (Compact, Chinese); detail of GitHub
  Radar `4938:29465` (Desktop, English) and `4938:29701` (Compact, Chinese); and the Studio Themes
  hero with its theme gallery `4968:31513` (Desktop, English). Each sets its `Website · Type scale`
  mode.
- Hub and detail parts: `Website / Plugin shelf` (`4937:29051`), `Website / Plugin chip`
  (`4946:29779`), `Website / Plugin action` (`4946:29846`, filled, bordered and plain),
  `Website / Plugin pagination` (`5700:34883`, compact examples at `5701:34867`),
  `Website / Plugin card` (`4951:29994`: Default, Hover and Focus), `Website / Plugin glance`
  (`5005:36668`, the detail hero's six facts, Regular and Narrow) with its `glance fact`
  (`5005:36567`), `Website / Plugin use card` (`4952:29937`), `Website / Plugin install step`
  (`4952:29941`), `Website / Plugin install fallback` (`4953:30107`), `Website / Plugin place
  part` (`4952:29945`) and `card` (`4952:29949`), `Website / Plugin setting row`
  (`4952:30001`) with its `setting value`
  (`5009:36734`: Secret, Menu and Field, drawn as Atd's Settings draws them) and `toggle value`
  (`4952:29969`), `Website / Plugin permission` (`4953:29944`), `Website / Plugin privacy row`
  (`4953:30045`), `Website / Plugin always card` (`4953:30046`), `Website / Plugin details`
  (`4953:30092`) and `Website / Plugin fact` (`4938:29464`).
- Demo scenes: `Website / Plugin display` (`4949:29888`) holds `Website / Plugin scene`
  (`4949:29925`, one variant per surface, Full and Compact) built from the steps
  `Website / Scene step / User` (`4959:31108`), `Agent` (`4947:29835`), `Tool` (`4978:32296`, Read,
  Edit and Shell), `Ask` (`4947:29848`), `Blocked` (`4947:29860`), `Command` (`4947:29877`),
  `Notification` (`4947:29896`), `Status` (`4947:29897`) and `List` (`4947:29981`, Card and
  Framed: Atd's plugin view with its breadcrumb and 48 pt two-line rows), with
  `Website / Scene · Traffic lights` (`4985:32769`) and `Website / Scene phone` (`4949:29926`). The
  desktop docks Atd's panel 16 pt from the work area's edges, 20 pt under a banner.
- Themes: `Website / Plugin theme preview` (`4950:29887`) and `Website / Plugin theme swatches`
  (`4998:36602`, Regular and Small), painted by explicit modes of the local plugin-themes variable
  collection (`4943:5`): Moss, Indigo and Slate, each light and dark.
- Catalog covers use `Website / Plugin brand preview` (`5499:42498`), with editable
  desktop English and compact Chinese examples at `5499:42505`.
- Shared: `Website / Site nav` (`3686:8984`, its Plugins link exposed) and `Website / Site footer`
  (`3686:9020`).

Known differences from the code: Figma has no dot-grid fill, so displays are plain ink with a
hairline; it has no saturate, so the panel glass is approximated from the theme background with a
heavier blur; the closing title's Chinese falls back from Doto to a solid face around the dotted
“Atd”; and scaled scene instances round their text boxes up, so a notification banner reads a
few points taller than the code draws it.

## Docs

`/docs` (and `/zh/docs`) holds Atd's guides and references in three sections
(`src/content/docs-sections.ts`): Get started (install, permissions, a model, the first task), Using
Atd (each everyday capability, from commands to computer use) and Plugin development. The hub shows
the heading lit in dots, a search key, then each section under its name and summary, its docs as
numbered opaque text cards. Each doc is its own page at `/docs/<slug>`, a sibling of a post's
reading layout: a back button to the hub, the list of every doc, a header (the section's name as a
readout, the title, the description and the date), the contents (every `##`), the text and links to
the previous and next docs. Below 1100px the list folds into a disclosure under a search key, both
above the header, and the contents sit under the header; from 1100px the back button, the search
key and the list stand in a sticky column beside the text; from 1280px the contents take a sticky
column of their own. The sticky columns start at the same top as the header, where they stick, so
from the first scroll only the text moves until the doc ends. The lists and the disclosure work
without script.

The parts a doc sets into the plate are opaque, a shade above it like the blog's cards: code under a
bar naming its file or language, with a key that copies it; tables between hairlines, scrolling
sideways when too wide; callouts labelled beside an LED, unlit for a note, lit for a tip and lit
with a halo for a warning, so they differ without color; and figures with a caption.

Whatever scrolls on its own (the list of docs in its sticky column, the contents, the search
results, a wide code block or table) scrolls in the site's scroll area, as the blog's contents do
(see [Design rules](#design-rules)).

The nav links to the docs before the blog, marking them current on the hub and on every doc; the
footer lists them under Resources. The hub is a `CollectionPage` with an `ItemList` of the docs, a
doc a `WebPage` holding a `TechArticle` with breadcrumbs; the sitemap dates a doc by its `updated`
and the hub by the latest one, and `llms.txt` indexes every doc while `llms-full.txt` holds their
English text.

### Search

Search finds any stretch of any doc in the page's language: a doc's opening, a `##` section or a
`###` part, matched on its headings, the doc's title and its text, code included; a doc's opening
counts the title as its heading, so searching a doc's name leads to its start. The search key on the
hub and beside every doc opens it, as do ⌘K or Ctrl+K anywhere on a docs page and `/` outside a
field. A Radix dialog holds a cmdk list, which owns the field, the arrow keys and Enter;
[MiniSearch](https://lucaong.github.io/minisearch/) ranks the results, so cmdk's own filtering is
off. Before anything is typed the list shows every doc; each result shows its doc, its heading and
the text around the first match, words found marked, and Enter or a click opens the doc at that
heading.

Matching is full-text and forgiving: prefix matching finds words as they are typed, and words of
four letters or more allow one misspelling (two from six letters). Text and queries are split the
same way (`src/pages/docs/search/tokenize.ts`): Chinese runs into overlapping character pairs,
which need no dictionary, and other text into words with `Intl.Segmenter`, a word joined by `.`,
`_`, `/`, `:` or `@` also into its parts. The build writes each language's records
(`docs-search-index.ts`) as a chunk of their own; the page loads them and MiniSearch only when
search first opens, and a failed load is tried again the next time.

### Content

Each doc is one Markdown file per language, `src/content/docs/en/<slug>.md` and
`src/content/docs/zh/<slug>.md`; the file name is the slug. Its YAML frontmatter holds `title`
(English up to 48 characters, Chinese up to 20), `description` (plain text, English about 110–155
characters, Chinese up to 80), `section` (an id from `docs-sections.ts`), `order` (its place in the
section) and `updated` (`YYYY-MM-DD`); the last three are the same in both languages.
`docs-content.ts` validates every file at build time and fails, naming the file, on anything else.

The body is a Markdown subset (`docs-markdown.ts`):

- `##` and `###` headings only, in the same order and levels in both languages. Anchors come from
  the English headings (`## Push it to Atd` → `#push-it-to-atd`), so links work in both languages.
- Paragraphs with `**bold**`, `*italic*`, `` `code` `` and links to `https://`, a site path or
  `#anchor`. A link into the docs (`/docs/<slug>#anchor`, `/zh/docs/…` in Chinese) must name a doc
  and an anchor that exist.
- Flat bulleted or numbered lists; GFM tables of up to four columns.
- Fenced code with a language (`sh`, `json`, `ts`, `js`, `html`, `css`, `text`) and an optional
  `title="plugin/plugin.json"` for its bar. Non-`text` blocks are tokenized at build time in Node
  with `@pierre/highlights` (`docs-highlight.ts`) into 19 semantic `data-tok` roles styled by
  `--code-*` tokens (`src/styles/tokens.css`, `src/pages/docs/docs.css`); the browser receives only
  plain token runs, never `@pierre/highlights` or a WASM runtime.
- Callouts: a blockquote opening with `[!NOTE]`, `[!TIP]` or `[!WARNING]`, holding paragraphs and
  lists.
- An image alone in its paragraph, with a description and an optional caption:
  `![What it shows](/media/docs/<slug>/<name>.en.webp "Caption")`. Images are 1440 × 900 WebP, one
  per language, in `public/media/docs/<slug>/`; Vercel serves them with the site.

Raw HTML, rules, footnotes, strikethrough, nested lists, inline images, setext headings and indented
code are refused. `oxfmt` formats the files at 80 columns (an override in the root `.oxfmtrc.json`),
code included, so code fits the text column at its full width without scrolling. Write for the
section's reader: people using Atd on their Mac in Get started and Using Atd, step by step and in
the app's own labels for each language; developers in Plugin development, commands and files shown
rather than described. Docs explain how to do things; the capability pages and the FAQ make the
case for them, so a doc links them rather than repeating them. Ground every claim in the code.

The bodies stay out of the main bundle: `virtual:atd-docs` holds every doc's facts, and each doc's
body is a chunk of its own (`virtual:atd-doc/<slug>`): the prerender loads it into the page's
hydration data, and a link to the doc loads it before showing the page. The pages' own copy is in `src/pages/docs/copy.ts`. The CMS edits docs
too (`admin/config.yml`), in raw Markdown by default so the subset survives.

### Design

The pages are designed in the project design file's `Website / Docs · Review · code-backed` section
(`4853:23588`, on the Website page): the hub (`4893:24803` Desktop, English; `4893:25063` Compact,
Chinese), a doc (`4871:23753`, `4887:24255`, and `4880:24088` in an 800px-tall window) and search
(`4897:137372`, `4900:25593`). They are built from `Website / Site nav`, `Website / Site footer` and
`Website / Post contents` with the docs' own components: `Website / Docs hub section` and its
`Website / Docs card`; `Website / Docs nav` (Input Pointer or Touch) with `Website / Docs nav group`
and `Website / Docs nav link`, and `Website / Docs menu` (Closed or Open) below 1100px; `Website /
Docs search key` and `Website / Docs keycap`; `Website / Docs search dialog` (Browse or Results)
with `Website / Docs search item`; and in the text `Website / Code block`, `Website / Doc table` (an
Overflow switch for the sideways fade), `Website / Doc callout`, `Website / Doc figure` and `Website
/ Doc pager link`.

The images' sources are frames named after their files: the plugin docs' in
`W · Website · Docs · Plugin images (2026-12-03)` (`4831:22472`) and the guides' in
`W · Website · Docs · Guide images` (`4908:413836`). Screens in them are copies of the app's own
review frames with the renderer's copy in each language, a schematic where a whole Mac is meant;
each is exported at 1x and converted to WebP at quality 85.

## Capability pages, FAQ and search

`/features` (and `/zh/features`) is the capability hub: its heading and lede, then one card per
capability linking to its page. `/features/<slug>` is one capability's page, read like a post: a
back button to the hub, a centered header (the capability's name as a readout, the `h1`, a lede, the
download key and the source link), its illustration, then contents beside
the sections, the capability's questions (always expanded), related capabilities, the release notes
that introduced or changed it, and a closing download key. `/faq` groups its questions under
headings, each answer optionally followed by a link to the capability page that covers it. These
pages reuse the blog's layout and card classes (`pages/blog/blog.css`) with their own
`features.css`, `faq.css` and the shared `ui/qa.css`. An illustration composes the showcase's
backdrop with a transparent foreground: the showcase case that depicts the capability, or a scene
of its own made the same way and kept off the homepage timeline (`public/cases/features/<lang>/`,
see [`public/cases/README.md`](public/cases/README.md)). Every footer carries a directory linking the hub, each
capability, the FAQ, the blog, and the repository and its releases, so each page links them all.

### Content

`src/content/features/types.ts` and `src/content/faq/types.ts` define the content. A capability
module holds both languages' name, card summary, head title (within about 60 characters in English
and 30 in Chinese, ending in `— Atd`), head description (about 120–155 characters in English, at
most 80 in Chinese), `h1`, lede, sections, questions and keywords, plus its `illustration` (a
showcase case, or its own scene with a description in each language), the pages it relates to, the posts that introduced or changed it, and `updated`, the day
of its last substantive edit. FAQ questions and answers are written per field, so both languages
always list the same questions.

- A slug is the page's URL in both languages; keep it once published. To add a capability, add its
  slug to `FEATURE_SLUGS` and its module to `featurePages` in the same order (the hub's); the build
  fails when the two lists differ.
- Describe what the released version (`site.version`) does, checked against its tag, and never
  compare with other products. Bump `updated` with every substantive edit.
- Section ids must not be `questions`, `related` or `release-notes`, which the page uses itself.
- The modules are plain TypeScript that the build also reads outside the bundle (`src/routes.ts`,
  `scripts/`): keep `.ts` import extensions, and import `content/cases.ts` for its types only.

### Design

The pages are designed in the project design file's `Website / Features & FAQ · Review · code-backed`
section (`4378:16466`, on the Website page): the hub (`4380:16499` Desktop, English;
`4381:335349` Compact, Chinese), the computer use page (`4382:18910`, `4383:19588`) and the FAQ
(`4383:20861`, `4383:21088`), with `Example · Release notes (Screen capture)` (`4383:21324`). They
compose the blog's components with `Website / Blog card` (layouts Capability and Text),
`Website / Case frame` (the shared backdrop under a swappable foreground),
`Website / QA item`, `Website / Post list item` and `Website / Release note link`.
`Website / Site footer` carries the directory in both layouts, built from `Website / Footer link`
(Input Touch or Pointer, with an External arrow).

### Search outputs

`seo/page-head.ts` decides each page's head facts and `head.ts` renders them. A page is indexed,
unlisted (the diagnostic downloads: `noindex`, outside the sitemap) or missing (the 404 page, and on
the dev server an unknown capability slug). Every page carries the `WebSite` and `Person` nodes; the
home page adds its `WebPage` and the `SoftwareApplication` (`#app`), which other pages name in
`about`. The blog list is a `Blog`, a post a `BlogPosting` with breadcrumbs and article tags
(published and modified time, author, section and one tag per keyword), the hub a `CollectionPage`
with an `ItemList` of the capabilities, a capability page a `WebPage` with breadcrumbs and an
`FAQPage` of its questions, `/faq` an `FAQPage` with breadcrumbs, and the docs as [Docs](#docs)
describes.

The sitemap's `lastmod` is a post's date for posts, `updated` for a capability page, a doc, a
plugin and the FAQ, the latest `updated` among entries on each listing, and the newest post's
date for the other pages. Posts list their images. `robots.txt` allows everything except `/api/`
and `/downloads/`. `llms.txt` indexes content pages and category entry points. `llms-full.txt`
holds the capabilities, the FAQ, the docs, the plugins and every release in English.
`public/llms.txt` is the static copy the build replaces; keep its page list in step.

## Header language menu and GitHub entry

The header end cluster places a 44 px Lucide language icon button, a bordered GitHub Star link, and
the primary white download key side by side. Radix handles keyboard navigation, dismissal, focus
restoration and viewport collision for the end-aligned language dropdown; the English and 简体中文
links keep their language routes and remember explicit choices, with a checkmark on the current
language. The language button and menu states (`2495:144651`) reuse the website's monochrome tokens
and remain connected to the shared Lucide library.

The GitHub entry (`src/sections/nav/github-mark.tsx`, canonical `Brand / GitHub` from
`logos.lndev.me`) links to the repository in a new tab using a secondary bordered key beside
`Download` (`Website / GitHub button`): `44 × 44 px` icon-only below `416 px`, `Star` from `416 px`,
and `Star | <count>` from `480 px` upward, with explicit screen-reader context (`Star Atd on
GitHub (<count>)` / `在 GitHub 为 Atd 点亮 Star（<count>）`). The build takes one snapshot
(`src/lib/site-facts.server.ts`, falling back to `GITHUB_STARS_FALLBACK` offline) that every page
renders and carries in its hydration data, so first paint never shifts, and the Vercel Function at `api/github.ts` (mirrored on Vite
dev and preview servers at `/api/github`) revalidates the live count through the Vercel CDN cache
(`s-maxage=1800, stale-while-revalidate=86400`).

## Interface showcase

The showcase presents twelve static product illustrations in three groups: in place (selection,
review, screenshot and Atd for Chrome), panel and conversation (main panel, conversation and Mini
Panel), and apps and connections (plugin marketplace, computer use, Apps, automations and settings).
Each scene uses editable, connected product components on the canonical Figma Website page and is
exported as a 1440 × 900 transparent WebP in English and Chinese. Product compositions have safe margins over
one shared backdrop; Mini Panel anchors to the right, while the other scenes stay centered.
The source nodes, backdrop credit and export settings are
in [`public/cases/README.md`](public/cases/README.md). The homepage loads images only; earlier case
clips remain archived source material.

On wide screens, the grid-aligned showcase container grows to 1680 px, with a numbered index
beside a sticky 16:10 image that also stays within the viewport's available height. The step nearest the
image's middle becomes current (`use-case-timeline.ts`); its title brightens, its description
types in **without a caret**, and its foreground image and caption appear. An interrupted description
keeps its typed prefix while fading out and restarts from the complete source when selected again.
Captions fade out for 150ms before the latest caption fades in for 250ms; pending entrances are
cancelled on another selection so sentences never overlap. The backdrop remains
stationary outside the slide transitions. The LED rail follows the reading
line. Nearby images load lazily, and reduced motion keeps the same static artwork. On narrow
screens, each image sits above its own title and complete description. An image failure shows a
localized message. Each step retains its URL hash, such as `#screenshot`.

The desktop (`2564:159138`, 1280 px), wide (`4252:13350`, 1920 px), and compact
(`2564:159288`, 320 px) Figma reviews use instances of the new
`Showcase / <case> / <language>` compositions from `project/4227:9667`. Their case steps remain
connected to `Website / Case step`; the shared component documents the cursor-free reveal.
Bilingual labels, titles, descriptions, captions and image alt text live in `src/content/cases.ts`;
section-level copy lives in `src/sections/cases/copy.ts`.

The former standalone Automations section is no longer mounted; automations appear in this showcase.

## Archived Privacy section

The homepage no longer mounts the Privacy section (`src/sections/privacy/`) or its navigation link;
its message lives on as the features display's “Runs locally” channel.
Its board, which showed what stays on the Mac and what leaves it with a cloud or a local model,
remains in the source, and its review (`2504:145342` desktop, `2504:145595` compact) remains in the
project design file with the components `Website / Privacy board`, `Website / Privacy line`,
`Website / Model switch` and `Website / Privacy promises`.

## Archived Summon demo

The homepage no longer mounts the Summon section or its shortcut demonstration. Its former native
captures remain in `public/summon/`, with source selection in `src/content/summon.ts`. They are not
loaded by the homepage. Background credit and capture provenance are preserved in
[`public/cases/README.md`](public/cases/README.md).

## Hero words

The hero display shows the words in `heroCopy.words` (`src/sections/hero/copy.ts`) in turn, starting with
the name, like a terminal: a block cursor of dots backspaces each word away and types the next, a
character at a time, then blinks while the word rests (`src/gl/typing.ts` sets the pace; the rasterizer
records which character each dot belongs to and where the cursor stands after each one). The name is
set as large as it fits; the words after it share one size, so typing among them stays on one line; `|` marks
where a word may break onto two lines on narrow screens. The display is drawn, so the words stay the
same in both languages; the page's heading (`heroCopy.title`) says what they mean in each. For visitors
who prefer reduced motion the display holds the name with a steady cursor.

## Motion

Entrances use one attribute protocol, documented in `src/styles/motion.css` and `src/motion/reveal.ts`:
`data-reveal="<effect>"` marks an element that arrives with an effect (rise, fade, plot, draw, power, light,
drop, wave, decode, type), and `data-reveal-group` makes a container's elements arrive
together, staggered. The page script marks them `data-revealed` as they scroll into view; `useRevealed`
starts a demo's own sequence from the same moment. Without script, in print and under reduced motion,
everything is simply shown.

## Design rules

- Tokens live in `src/styles/tokens.css`; components use them instead of literal values.
- The Apple web kit (`src/styles/apple-kit.css`) supplies the glass material, buttons, press and focus
  states, and motion tokens. It is generated, not edited; regenerate it with the apple-design skill:
  `python3 .agents/skills/apple-design/scripts/build_kit.py base type glass states button motion scroll-edge card --css apps/website/src/styles/apple-kit.css`.
- Two materials, both in `src/styles/base.css`: the plate (`.plate`, perforations registered to the plate,
  so the container's edges and the seams run between dots) and the display (`.display`, black glass with
  finer LEDs). What a display shows is drawn in dots. The nav is a matte strip, not glass.
- Type has three roles: headings lit in dots (`.dot-text`), printed legends (`.legend`, small and sentence
  case) and readouts in Doto (`.readout`). Section headings and ledes share the page's center line;
  legends and readouts provide supporting detail within each demo.
- Keep each plate to one message and one demo; cut copy before adding more.
- A region that scrolls on its own, inside a page that scrolls (a list in a dialog, a sticky column,
  a wide code block or table), uses `ScrollArea` (`src/ui/scroll-area.tsx`), never the browser's
  own bars: Radix keeps native scrolling (touch, wheel and keyboard) and draws a thin overlay thumb
  while the pointer is over the region, and an edge where the content continues fades. The owner
  sizes the area from its own container and pads the content inside it, not the viewport, so the
  fades and the bar stay at the edges.
- A card that opens a page (the kit's `card pressable` link, or a card whose title is its
  `card__link`, as on the plugins hub) is clickable all over, with the hover fill under a mouse and
  the focus ring around the whole card. It answers a click without the kit's button press: it
  neither shrinks nor darkens (`src/styles/base.css`), while the controls inside a card keep theirs.
- Motion animates only `transform` and `opacity`, pauses off-screen, and falls back to fades or stillness
  under reduced motion. Every interaction has a keyboard path.
- The repository's Oxlint rules apply: no `style` props or `<style>` elements in JSX, static class names
  (state goes in `data-*` and `aria-*` attributes), and at most 350 lines per `.ts`/`.tsx` file.

## Deployment

The Vercel project `atd-agent` is connected to `JUNERDD/Atd` with
`apps/website` as its Root Directory:

- A push to `main` deploys production; other branches and pull requests get preview deployments.
- Commits that change nothing in `apps/website` or its workspace dependencies are skipped (the project's
  "skip unaffected projects" setting).
- `vercel.json` sets the filtered install, the build, clean URLs without trailing slashes, long-lived
  caching for hashed assets, and security headers.
- Vercel publishes the build's media, then checks them. `assets:publish` uploads the keys the
  `atd-assets` bucket lacks, with the R2 credentials described below, so a push that changes media
  needs no manual upload or redeploy. With `VITE_ASSET_BASE_URL` configured, `assets:check` then
  fails the deployment before it replaces the current site if a CDN object is missing or serves the
  wrong headers. A build without the credentials (a fork's preview, a local build) skips the upload
  and leaves the decision to the check.
- The project variable `ENABLE_EXPERIMENTAL_COREPACK=1` makes Vercel use the repository's pinned pnpm
  (`packageManager` in the root `package.json`); the project runs Node.js 24.

### Domain and media delivery

The production origin is `https://atd.best`; `www.atd.best` redirects to the apex through Vercel.
Cloudflare remains authoritative DNS (grey-cloud DNS Only on the apex and `www`, direct to Vercel, with Zone SSL/TLS set to `Full (strict)` and `Always Use HTTPS` enabled). Set Vercel build variables `SITE_URL=https://atd.best` and
`VITE_ASSET_BASE_URL=https://assets.atd.best`. The latter is public configuration, never a credential.
The dedicated R2 bucket is `atd-assets`, exposed through its custom domain `assets.atd.best` with a Cloudflare Cache Rule (`cache: true`, `edge_ttl: respect_origin`, `browser_ttl: respect_origin`).
Production builds on Vercel (`VERCEL_ENV=production`) inject the manual Cloudflare Web Analytics beacon (`src/root.tsx`) so preview and local builds do not pollute production analytics. The beacon counts navigations within the page as page views too (its single-page-app tracking follows the History API).

Only raster images and videos under `public/cases/` and `public/summon/` enter the media pipeline.
Their keys are `assets/media/<source-name>-<first-16-SHA256-characters>.<extension>`.
The client and prerender server share the same generated URLs. Without an asset base, builds serve
those hashed files locally; development uses the original public files. JavaScript, CSS, fonts,
brand images, icons and the Open Graph image stay on Vercel. Original media copies are omitted from
the built site, while the hashed media remain available for upload and local rollback builds.

`dist/client/asset-manifest.json` records every media key, byte count, full SHA-256, MIME type and
`public, max-age=31536000, immutable` policy. Uploads go through the bucket's S3 API with an R2
API token scoped to `atd-assets` alone: in the Cloudflare dashboard, R2 → Manage API tokens →
Create Account API token, permission Object Read & Write, applied to `atd-assets` only. Store its
Access Key ID and Secret Access Key, with the account ID, as the sensitive variables
`R2_ASSETS_ACCESS_KEY_ID`, `R2_ASSETS_SECRET_ACCESS_KEY` and `R2_ASSETS_ACCOUNT_ID` in the Vercel
project's Production and Preview environments. Wrangler cannot use such a token: object-level
tokens work only with the S3 API, while Wrangler's object commands call the Cloudflare REST API,
which would need an account-wide Admin token. Never put credentials in `VITE_*` or commit them.
To publish by hand, export the same variables and run these from the repository root:

```sh
SITE_URL=https://atd.best VITE_ASSET_BASE_URL=https://assets.atd.best pnpm --filter @atd/website build
pnpm --filter @atd/website assets:upload --bucket atd-assets --dry-run
pnpm --filter @atd/website assets:upload --bucket atd-assets
pnpm --filter @atd/website assets:check --base https://assets.atd.best --origin https://atd.best --full
```

Uploads validate local bytes and hashes, ask the bucket which keys it already holds, upload only
the others and never delete objects; a held key whose size differs fails instead of being
overwritten. `--dry-run` lists what would be uploaded. Delivery checks verify local hashes, remote size, MIME type, CORS, immutable caching and
byte-preserving video ranges; `--full` also compares every downloaded SHA-256. Configure bucket CORS
for GET and HEAD from `https://atd.best` (and any explicitly supported preview origins), allowing
Range and exposing Content-Length, Content-Range, Accept-Ranges and Cache-Control.
The checked-in `r2-cors.json` allows GET/HEAD from any origin because these are public media;
this also supports preview deployments. Apply it with
`pnpm --filter @atd/website exec wrangler r2 bucket cors set atd-assets --file r2-cors.json`.
The independent [R2 budget guard](../../ops/r2-budget-guard/README.md) can pause the media and
download buckets' public endpoints when the shared account approaches its allowance.

### Installer downloads

The homepage download section centers two installer links under a soft monochrome gradient. The
animated dot field belongs to the shared footer. The links stack on small screens. Compatibility,
version and license appear below them. The desktop, wide and compact reviews are `2835:173726`,
`4259:15568` and `2835:174185` on the Website page.

The download section offers an explicit Apple silicon / Intel choice, and the nav's download key
jumps to it rather than guessing the visitor's architecture. Installers are published per
architecture, both for macOS 15 or later:
`https://downloads.atd.best/latest/Atd-arm64.dmg` (Apple silicon) and
`https://downloads.atd.best/latest/Atd-x64.dmg` (Intel). These permanent URLs track the newest
verified stable installer without rebuilding the website for each release, and save as
`Atd-<version>-<arch>.dmg`.
The release workflow mirrors GitHub's original bytes to the separate `atd-releases` R2 bucket;
the latest URL's cache expires within 60 seconds. The root README also keeps a GitHub alternative.
A quiet line under the keys offers the preview builds, `https://downloads.atd.best/rc/Atd-arm64.dmg`
and `https://downloads.atd.best/rc/Atd-x64.dmg`, only for an architecture whose candidate is newer
than `site.version`. Once the page runs it reads the channel's `rc.json` through the same-origin
`/downloads/rc.json` (a rewrite in `vercel.json`, a proxy on the dev and preview servers, since the
download host sends no CORS headers); the prerendered page, a failed read, and a channel that has
fallen back to the stable release or an older candidate all leave the line out.
See the [release mirror instructions](../../ops/release-downloads/README.md) for channels,
credentials, verification, and manual retries. Installed apps update from the same bucket's `appcast.xml` (Apple silicon) or
`appcast-x64.xml` (Intel).

### Media rollback

Rollback: promote the previous known-good Vercel deployment using
`vercel rollback <previous-production-deployment-url> --scope "$VERCEL_SCOPE"`, setting
`VERCEL_SCOPE` to the deployment team's slug from your private project context. Keep historical
R2 keys so previous deployments continue to resolve their media. To restore entirely local delivery,
remove `VITE_ASSET_BASE_URL` from the relevant Vercel environment and rebuild/redeploy; locally use:

```sh
SITE_URL=https://atd.best VITE_ASSET_BASE_URL= pnpm --filter @atd/website build
pnpm --filter @atd/website assets:check
```

Build/public paths are implemented with Vite's supported plugin API. Uploads sign their S3
requests with [aws4fetch](https://developers.cloudflare.com/r2/examples/aws/aws4fetch/), the
client Cloudflare documents for R2, rather than custom authentication; Wrangler still applies the
bucket's CORS.

## Diagnostic downloads

`/debug` (English) and `/zh/debug` (Chinese) are standalone support download pages. They preserve
language when switching, explain the reproduction/export steps, and link back to the regular
installer. They have `noindex, nofollow` metadata and `X-Robots-Tag` response headers, are excluded from the sitemap, and do not add
a diagnostic download to the main navigation or regular download section.

The page loads `/downloads/debug.json`, proxied to
`https://downloads.atd.best/debug/manifest.json` by Vercel and the local Vite configuration.
Only a valid version-1 debug manifest enables download links. It must name a diagnostic version,
source revision, runtime/focus profile and architecture entries containing size, SHA-256,
minimum macOS and an immutable URL below `/debug/builds/<revision>/<version>/` on the download
host. A 404 shows that no package is available; failed or malformed reads offer Retry. No fallback
to regular or preview builds is made. JavaScript is required to load current availability.

The permanent `debug` branch owns package recording, signing, verification and the channel
publisher. This website change is maintained separately on a main-based branch: never merge
`debug` into `main`. Successful diagnostic builds update only their own channel, after both
installers and their dependencies pass delivery checks. This website ships no recorder and no logs.
