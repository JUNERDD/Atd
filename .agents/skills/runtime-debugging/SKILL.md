---
name: runtime-debugging
description: Use when a task needs rendered, native, or service behavior from the macOS app — reuse the user's dev environment, inspect it with Safari Web Inspector, logs, or HTTP, and read facts. Isolate only on explicit request.
---

# Runtime debugging

Procedure for the rules in `AGENTS.md` → [Commands And Local Runtime](../../../AGENTS.md#commands-and-local-runtime).
Reuse the user's dev environment, attach tooling, and read facts. Follow the explicit-request rules in `AGENTS.md` for launching, restarting, or isolating the project runtime.

## When to use

- A change's acceptance criteria depend on what actually renders or what the native window does.
- A bug report describes behavior you cannot settle by reading source: computed styles, focus order, bridge or relay round-trips, window geometry, console errors, network calls.
- You need evidence for [Visual Acceptance](../atd-design-system/SKILL.md#visual-acceptance), or a repeatable repro for a flaky interaction.

Not for: pure source questions or aesthetic judgement — Web Inspector answers what is computed and rendered, not whether it looks good.

## Non-disruptive automation

- Keep the user's foreground app, keyboard focus, pointer, clipboard, and workspace intact. Drive a test-owned surface directly without raising windows, switching Spaces, or sending global input. Bound the workload and stop the affected check if it interferes with normal use.
- For requested end-to-end tests, use a temporary helper with known inputs when needed. Exercise the production path through the observable result. Check permissions without prompting and restrict capture to test-owned content. If a stage needs user interaction or broader access, continue independent checks and identify the unverified stage. Never silently fall back to capturing the desktop.
- For long screenshots, scroll a test document continuously at varying speeds, including reversals and repeated content. Feed actual ScreenCaptureKit output through the product's stitching, preview, and export code. Compare exported rows against the source for gaps and duplicates. Track the preview selection against known positions during scrolling to detect stalls and single-frame jumps to the top. Report latency with its measurement endpoints. Injected frames cover downstream processing only.
- On success, failure, or cancellation, stop test streams, close helper windows, and remove temporary processes and files you created. Keep requested evidence free of unrelated user content.

## Launch paths

| Surface             | Launch                                                                                                                                                     | Attach                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service             | Reuse the dev service, or start `pnpm dev:headless`; ready once its data directory has `endpoint.json`                                                     | HTTP to the `url` in `endpoint.json` with the bearer token from `auth/token`                                                                                                            |
| Native app, Debug   | Reuse the Debug app, or start `pnpm dev`                                                                                                                   | Safari Web Inspector for the page; unified logs or Xcode for the shell                                                                                                                  |
| Native app, Release | Build with `pnpm --filter @atd/macos build:release`, then launch with the dev data directory, the installed app quit and no service using that directory   | The shell and bundled service logs; no Web Inspector                                                                                                                                    |
| Atd for Chrome      | Build with `pnpm dev:extension` (emits `dist/dev` with external sourcemaps and auto-reloads) and load unpacked in `chrome://extensions` with the Debug app | `chrome://extensions` service worker DevTools; `<dataDir>/logs/chrome-extension.jsonl`, `<dataDir>/computer/browser-workers/*.log`, and `os.Logger` categories `chrome` / `chrome-host` |

- The native Debug app (`pnpm --filter @atd/macos build`) only connects: it reads `endpoint.json` and `auth/token` from `AI_AGENT_DATA_DIR` (default: the dev data dir `~/Library/Application Support/AgentService Dev`) and never starts a service. `pnpm dev` reuses a verified unchanged build or builds it, then opens the registered `~/Applications/Atd Dev.app` through LaunchServices with its own `AI_AGENT_DATA_DIR` and `AI_RENDERER_DEV_ORIGIN` once Vite and the authenticated service identity both answer. LaunchServices keeps macOS privacy checks attributed to Atd instead of the launching terminal; do not execute `Contents/MacOS/Atd` directly. The supervisor owns only the application instance returned by that launch. It watches native sources/configuration and bridge/widget contracts, serializes rebuilds, and replaces that instance only after a successful build; failed builds keep it open. It skips building and opening when a Debug app (same bundle id) is already running — check `lsappinfo find bundleid=com.junerdd.ai.dev` first, and reuse the running app for the requested inspection, since a second instance exits at launch — and quits the app it opened when interrupted. Use `pnpm dev:headless` when no app is needed.
- Turbo watch rebuilds shared packages (including the Rust file index) and the service before restarting `dist/cli.js`; service resources in `view-kit/` and `product-skills/` also trigger a restart. Restarting interrupts active runs. A failed service/dependency build keeps the service stopped until a successful edit; the Vite server and native supervisor remain alive. Renderer/shared UI edits use Vite HMR, and unchanged generated Swift does not restart the app. Native supervisor script edits need a fresh `pnpm dev`. The local `apps/macos/DerivedData/dev-app-receipt.json` binds source/resource/generated-code content to the checkout, architecture, toolchain and signing context and checks both built and installed bundles. Bridge validation has an independent success record covering contracts, generators, dependencies, generated output and tool identities; unchanged inputs/outputs skip both schema and Swift checks. Generated-output edits also trigger validation; changes during validation must settle before certification. A full native-build hit skips Xcode and installation; a replaced installed copy is refreshed from a valid build. Remove the receipt to force a rebuild. Failed builds and edits arriving during a build do not certify a cache hit.
- Repeated development starts reuse successful Turbo watch outputs, including the file-index addon when the startup compiler context is known and unchanged; production native builds remain uncached. Custom compiler/Cargo settings disable native caching. The root task graph, launcher scripts, Cargo configuration and toolchain are startup snapshots: restart `pnpm dev` after changing them. The service development entry uses Node’s built-in compile cache (`NODE_DISABLE_COMPILE_CACHE=1` disables it). To diagnose slow starts, compare the development ready log’s `startupMs` with `initializeMs`; their difference includes module loading before initialization. Cache-hit task logs do not replay old compilation output. Session preparation and subagent delegation modules load on the first executing task; startup measurements must be paired with a first-task check, including Stop during that load.
- Vite needs its port free: 5181, or the port in `AI_RENDERER_PORT`. `scripts/dev-guard.mjs` refuses to start `pnpm dev` or `pnpm dev:headless` on a busy port. Only when isolation is explicitly requested, run beside another dev server by setting `AI_RENDERER_PORT=<free port>` and `AI_RENDERER_DEV_ORIGIN=http://127.0.0.1:<same port>` together, so the Debug app loads that server.
- The page runs only inside the shell. A plain browser on the Vite dev server gets no `window.desktop` bridge and shows only the "runs only inside the Atd app for macOS" notice, so every rendered check goes through the Debug app.
- The native page is WebKit, not Chromium: CDP clients such as chrome-devtools-mcp cannot attach. Debug builds set WKWebView `isInspectable`, so the expected path is Safari → Settings → Advanced → "Show features for web developers", then Develop → this Mac → the Atd page. The panel and the settings window are separate pages; the settings URL carries `#settings`. Release builds are not inspectable.
- The Swift shell logs through `Logger` under the subsystem `com.junerdd.ai` (categories such as `shell`, `relay`, `service`): `log stream --predicate 'subsystem == "com.junerdd.ai"'`. In Debug, the service's output stays in the `pnpm dev` terminal; a Release app writes it to `~/Library/Logs/AI/service.log`, keeping the previous four launches.
- Use `screencapture` for the OS-composited window; page screenshots do not show the native glass.

### Atd for Chrome

When investigating behavior across the Chrome extension, the Native Messaging host, or the browser worker, combine the cross-process logs with Chrome's own extension DevTools:

- **Extension and browser worker logs.** In Development, forwarded extension events are written to `<dataDir>/logs/chrome-extension.jsonl` (with `.1.jsonl` rotation; Release writes to `~/Library/Logs/AI/chrome-extension.jsonl`), and browser worker `stderr` JSONL lives at `<dataDir>/computer/browser-workers/*.log` (CDP connect failures, unexpected disconnects, deduplicated target drops, and operation errors).
- **Shell unified logs.** Filter `os.Logger` output for Chrome channel and native host events with `log stream --predicate 'subsystem == "com.junerdd.ai" AND (category == "chrome" OR category == "chrome-host")'`.
- **Dev sourcemaps.** `pnpm dev:extension` builds `dist/dev` with external `.map` files (and exposes `src/content/index.js.map` to webpage DevTools in dev only) so stack traces and breakpoints in Chrome DevTools map back to the TypeScript sources without bloating the runtime scripts.
- **CDP and `chrome-devtools` MCP boundary.** Standard `chrome-devtools` MCP `pageId` tools attach to regular page targets in the page's main world; they cannot attach to a Manifest V3 background service worker or inspect a content script's isolated world (or closed Shadow DOM). Use the extension's `chrome://extensions` "Inspect views: service worker" DevTools for background state, Chrome DevTools' execution-context selector for content-script isolated worlds, and the JSONL logs above to correlate extension, shell, and worker events.

### Prepare an explicitly requested isolated profile

Ordinary checks reuse the user's existing dev profile without resetting onboarding or seeding data. Only when isolation is explicitly requested, start `pnpm dev:headless` with a temporary `AI_AGENT_DATA_DIR` and a verified free renderer port. For checks unrelated to onboarding, use that service's authenticated `PATCH /v1/settings` route to set `onboardingCompleted: true` and `onboardingProgress: null`. Verify both fields with `GET /v1/settings` before launching the Debug app with the same `AI_AGENT_DATA_DIR` and `AI_RENDERER_DEV_ORIGIN`. The one-step `pnpm dev` launch opens the app before this preparation can finish.

Each fresh data directory otherwise starts the onboarding intro again. Within an explicitly isolated check sequence, reuse the prepared task-owned profile, or repeat this preparation for each new profile; do not seed or reset the user's profile to prepare these isolated checks. Keep the default onboarding state when first-run or onboarding behavior is what the task tests.

## Read facts, not dumps

- In the Web Inspector console, project the answer into a small value instead of dumping markup:

  ```js
  ({
    window: document.documentElement.dataset.window,
    composer: !!document.querySelector('.composer'),
  });
  ```

- Prefer the Elements and Accessibility panels over `outerHTML`. The app renders hundreds of nodes; a raw dump buries the answer.
- For "why is this value not applying", read `getComputedStyle` plus the ancestor chain before editing any call site: a value with no class of its own is inherited, and the fix belongs to the ancestor rule or the shared owner.
- For service state, query the `/v1` route that owns it and read the fields you asserted, rather than reading files in the data directory while the service runs.

## Pitfalls

1. **Reuse the user's Debug app.** One Debug app runs per bundle id. If it is open, `pnpm dev` does not open another. Attach for the requested work without another confirmation; do not quit it as task cleanup.
2. **Fresh data directories are localized.** A new data directory has no stored `language`, so the page resolves it from the OS locale and renders zh-CN on a Chinese macOS. Tests that assert English copy fail on such a machine for that reason alone — not because of your change.
3. **Keep dev access scoped.** Use the user's dev data and configuration by default. This does not authorize unrelated conversation history, credential disclosure, data resets, or inspection of the installed app's production data.
4. **Keep the security posture.** Do not disable the CSP header, the relay allow-list, the origin and `x-ai-relay` checks, or the native navigation lock to make debugging easier — renderer isolation is part of the behavior under test (the Swift relay tests in `apps/macos/Tests`). A temporary CSP change for a debug collector follows the AGENTS.md rule and is reverted at cleanup.
5. **Page-only truth is partial.** Web Inspector and page screenshots do not verify native window glass, composition, or corner clipping — say so instead of claiming the native surface is verified.

## Cleanup and evidence

- Preserve the user's dev environment after ordinary verification. Clean up explicitly requested isolated instances you started: interrupt their Turbo process so the service releases its lock and removes `endpoint.json`, and the app it opened quits; release their ports and delete their temporary data directories.
- Report the exact command, the facts read, and the unverified remainder. Follow [Environment Rules](#environment-rules) for temporary files and durable checks.

## Environment Rules

These rules come from the root `AGENTS.md`; its launch rule still applies.

| Surface                                                          | Launch                                                                                                                             | Attach                                                                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Service (HTTP, stream, dev restart)                              | Reuse the running dev service, or start `pnpm dev:headless`; ready once the dev data directory has `endpoint.json`                 | HTTP to the `url` in `endpoint.json` with the bearer token from `auth/token` in the same directory. |
| Native app, Debug (layout, bridge, relay, windows, surfaces)     | Reuse the running Debug app, or start `pnpm dev`, which opens it once the service and Vite answer                                  | Safari Web Inspector for the page; Xcode's debugger or the app's logs for the shell.                |
| Native app, Release (explicit Release verification request only) | `open --env AI_AGENT_DATA_DIR=<devDataDir> <Release Atd.app>` with the installed app quit and no service using that data directory | The app's and the bundled service's logs; no Web Inspector.                                         |

- The installed app's data directory remains outside ordinary development scope; use the user's dev data directory and existing overrides. When the user explicitly requests isolation, give the service and Debug app the same temporary `AI_AGENT_DATA_DIR` and use a verified free renderer port. Access to the dev environment does not authorize unrelated conversation history, credential disclosure, data resets, or destructive changes.
- A Release build shares the bundle id `com.junerdd.ai` with the installed app (the Electron 0.2.1 release until the P7 switch), and with it the Accessibility grant and the single-instance check. Run it only briefly with the installed app quit, and expect to grant the installed app Accessibility again afterwards.
- Debug builds set WKWebView [`isInspectable`](https://developer.apple.com/documentation/webkit/wkwebview/isinspectable). The expected path is Safari → Settings → Advanced → "Show features for web developers", then Develop → this Mac → the Atd page. WKWebView exposes no CDP endpoint, so CDP clients such as chrome-devtools-mcp cannot attach to the native app.
- Check whether the existing dev service and renderer are ready before launching replacements. For a new launch, verify its configured port is free (`lsof -nP -iTCP:<port> -sTCP:LISTEN`) and poll for readiness. The service takes an OS-assigned port; Vite uses 5181 unless the existing `AI_RENDERER_PORT` configuration moves it, and `scripts/dev-guard.mjs` refuses a busy port. A busy port calls for identifying and reusing the intended dev instance, not automatically creating an isolated one. Clean up task-owned temporary instances after explicitly requested isolated checks; preserve the user's dev environment.
- Renderer probes that POST to a loopback collector are blocked by the CSP header the scheme handler sends (`apps/macos/Sources/AICore/Relay/ContentSecurityPolicy.swift`; `index.html` has no meta CSP) — a passing `curl` never proves the page's fetch works. Temporarily extend the development `connect-src` with the collector origin, rebuild and reopen the Debug app (HMR does not refresh a CSP), and revert the edit at cleanup without committing it.
- The renderer is a WebKit page; the Swift shell is not a page. Use Xcode's debugger or the app's logs for the shell, the relay, and window geometry.
- Keep throwaway debugging scripts and screenshots in gitignored `tmp/` or `apps/desktop/.artifacts/`, and extend the existing Vitest, service, or Swift tests for durable checks instead of adding a parallel harness.
