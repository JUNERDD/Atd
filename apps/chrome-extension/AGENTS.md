# Chrome Extension Guidelines

These rules extend the root [AGENTS.md](../../AGENTS.md) for the Chrome extension in `apps/chrome-extension/`. The root guidelines still apply.

## Builds And Loading

- `pnpm build:extension` builds the Chrome extension (`apps/chrome-extension`, `apps/chrome-extension/README.md`) into `dist/release` and `dist/dev`, and `pnpm dev:extension` rebuilds `dist/dev` on every source change, content script included, after which the loaded dev extension reloads itself and re-injects its content script into the tabs that had one. Neither serves anything or joins `pnpm dev`: Chrome loads the folder unpacked, the dev flavor with the Debug app and the release flavor with the Release app, and a release build is reloaded in `chrome://extensions`. The Debug app reports `dist/dev` as its extension folder where it is, never copied and with no build to match, so Settings and the setup modal work under `pnpm dev`. The extension is not in the Chrome Web Store: the Release app embeds `dist/release` (its `bundle` step builds it) and keeps a copy in `~/Library/Application Support/<bundle id>/Atd for Chrome`, the folder people load once; the shell replaces it in one step when the app brings another build (`build.json`, written by both flavors), and an extension loaded from there reloads itself onto it.
