---
name: react-best-practices
description: 'Vercel Engineering React & Next.js performance rules (70 rules): waterfalls, bundle size, RSC, hydration, re-renders, and View Transitions.'
---

# Vercel React Best Practices

Comprehensive performance optimization guide for React and Next.js applications, maintained by Vercel. Contains 70 rules across 8 categories, prioritized by impact to guide automated refactoring and code generation.

## When to Apply

Reference these guidelines when:

- Writing new React components or Next.js pages
- Implementing data fetching (client or server-side)
- Reviewing code for performance issues
- Refactoring existing React/Next.js code
- Optimizing bundle size or load times

## Rule Categories by Priority

| Priority | Category                  | Impact      | Prefix       |
| -------- | ------------------------- | ----------- | ------------ |
| 1        | Eliminating Waterfalls    | CRITICAL    | `async-`     |
| 2        | Bundle Size Optimization  | CRITICAL    | `bundle-`    |
| 3        | Server-Side Performance   | HIGH        | `server-`    |
| 4        | Client-Side Data Fetching | MEDIUM-HIGH | `client-`    |
| 5        | Re-render Optimization    | MEDIUM      | `rerender-`  |
| 6        | Rendering Performance     | MEDIUM      | `rendering-` |
| 7        | JavaScript Performance    | LOW-MEDIUM  | `js-`        |
| 8        | Advanced Patterns         | LOW         | `advanced-`  |

## Quick Reference

### 1. Eliminating Waterfalls (CRITICAL)

- `async-cheap-condition-before-await` - Check cheap sync conditions before awaiting flags or remote values
- `async-defer-await` - Move await into branches where actually used
- `async-parallel` - Use Promise.all() for independent operations
- `async-dependencies` - Use better-all for partial dependencies
- `async-api-routes` - Start promises early, await late in API routes
- `async-suspense-boundaries` - Use Suspense to stream content

### 2. Bundle Size Optimization (CRITICAL)

- `bundle-barrel-imports` - Import directly, avoid barrel files
- `bundle-analyzable-paths` - Prefer statically analyzable import and file-system paths to avoid broad bundles and traces
- `bundle-dynamic-imports` - Use next/dynamic for heavy components
- `bundle-defer-third-party` - Load analytics/logging after hydration
- `bundle-conditional` - Load modules only when feature is activated
- `bundle-preload` - Preload on hover/focus for perceived speed

### 3. Server-Side Performance (HIGH)

- `server-auth-actions` - Authenticate server actions like API routes
- `server-cache-react` - Use React.cache() for per-request deduplication
- `server-cache-lru` - Use LRU cache for cross-request caching
- `server-dedup-props` - Avoid duplicate serialization in RSC props
- `server-hoist-static-io` - Hoist static I/O (fonts, logos) to module level
- `server-no-shared-module-state` - Avoid module-level mutable request state in RSC/SSR
- `server-serialization` - Minimize data passed to client components
- `server-parallel-fetching` - Restructure components to parallelize fetches
- `server-parallel-nested-fetching` - Chain nested fetches per item in Promise.all
- `server-after-nonblocking` - Use after() for non-blocking operations

### 4. Client-Side Data Fetching (MEDIUM-HIGH)

- `client-swr-dedup` - Use SWR for automatic request deduplication
- `client-event-listeners` - Deduplicate global event listeners
- `client-passive-event-listeners` - Use passive listeners for scroll
- `client-localstorage-schema` - Version and minimize localStorage data

### 5. Re-render Optimization (MEDIUM)

- `rerender-defer-reads` - Don't subscribe to state only used in callbacks
- `rerender-memo` - Extract expensive work into memoized components
- `rerender-memo-with-default-value` - Hoist default non-primitive props
- `rerender-dependencies` - Use primitive dependencies in effects
- `rerender-derived-state` - Subscribe to derived booleans, not raw values
- `rerender-derived-state-no-effect` - Derive state during render, not effects
- `rerender-functional-setstate` - Use functional setState for stable callbacks
- `rerender-lazy-state-init` - Pass function to useState for expensive values
- `rerender-simple-expression-in-memo` - Avoid memo for simple primitives
- `rerender-split-combined-hooks` - Split hooks with independent dependencies
- `rerender-move-effect-to-event` - Put interaction logic in event handlers
- `rerender-transitions` - Use startTransition for non-urgent updates
- `rerender-use-deferred-value` - Defer expensive renders to keep input responsive
- `rerender-use-ref-transient-values` - Use refs for transient frequent values
- `rerender-no-inline-components` - Don't define components inside components

### 6. Rendering Performance (MEDIUM)

- `rendering-animate-svg-wrapper` - Animate div wrapper, not SVG element
- `rendering-content-visibility` - Use content-visibility for long lists
- `rendering-hoist-jsx` - Extract static JSX outside components
- `rendering-svg-precision` - Reduce SVG coordinate precision
- `rendering-hydration-no-flicker` - Use inline script for client-only data
- `rendering-hydration-suppress-warning` - Suppress expected mismatches
- `rendering-activity` - Use Activity component for show/hide
- `rendering-conditional-render` - Use ternary, not && for conditionals
- `rendering-usetransition-loading` - Prefer useTransition for loading state
- `rendering-resource-hints` - Use React DOM resource hints for preloading
- `rendering-script-defer-async` - Use defer or async on script tags

### 7. JavaScript Performance (LOW-MEDIUM)

- `js-batch-dom-css` - Group CSS changes via classes or cssText
- `js-index-maps` - Build Map for repeated lookups
- `js-cache-property-access` - Cache object properties in loops
- `js-cache-function-results` - Cache function results in module-level Map
- `js-cache-storage` - Cache localStorage/sessionStorage reads
- `js-combine-iterations` - Combine multiple filter/map into one loop
- `js-length-check-first` - Check array length before expensive comparison
- `js-early-exit` - Return early from functions
- `js-hoist-regexp` - Hoist RegExp creation outside loops
- `js-min-max-loop` - Use loop for min/max instead of sort
- `js-set-map-lookups` - Use Set/Map for O(1) lookups
- `js-tosorted-immutable` - Use toSorted() for immutability
- `js-flatmap-filter` - Use flatMap to map and filter in one pass
- `js-request-idle-callback` - Defer non-critical work to browser idle time

### 8. Advanced Patterns (LOW)

- `advanced-effect-event-deps` - Don't put `useEffectEvent` results in effect deps
- `advanced-event-handler-refs` - Store event handlers in refs
- `advanced-init-once` - Initialize app once per app load
- `advanced-use-latest` - useLatest for stable callback refs

## How to Use

Read individual rule files for detailed explanations and code examples:

```
rules/async-parallel.md
rules/bundle-barrel-imports.md
```

Each rule file contains:

- Brief explanation of why it matters
- Incorrect code example with explanation
- Correct code example with explanation
- Additional context and references

## Full Compiled Document

For the complete guide with all rules expanded: `AGENTS.md`

## Bundled References

Read the matching reference file on demand for detailed upstream guidance:

- [`references/-sections.md`](references/-sections.md) — React rule: -sections
- [`references/advanced-effect-event-deps.md`](references/advanced-effect-event-deps.md) — React rule: advanced-effect-event-deps
- [`references/advanced-event-handler-refs.md`](references/advanced-event-handler-refs.md) — React rule: advanced-event-handler-refs
- [`references/advanced-init-once.md`](references/advanced-init-once.md) — React rule: advanced-init-once
- [`references/advanced-use-latest.md`](references/advanced-use-latest.md) — React rule: advanced-use-latest
- [`references/async-api-routes.md`](references/async-api-routes.md) — React rule: async-api-routes
- [`references/async-cheap-condition-before-await.md`](references/async-cheap-condition-before-await.md) — React rule: async-cheap-condition-before-await
- [`references/async-defer-await.md`](references/async-defer-await.md) — React rule: async-defer-await
- [`references/async-dependencies.md`](references/async-dependencies.md) — React rule: async-dependencies
- [`references/async-parallel.md`](references/async-parallel.md) — React rule: async-parallel
- [`references/async-suspense-boundaries.md`](references/async-suspense-boundaries.md) — React rule: async-suspense-boundaries
- [`references/bundle-analyzable-paths.md`](references/bundle-analyzable-paths.md) — React rule: bundle-analyzable-paths
- [`references/bundle-barrel-imports.md`](references/bundle-barrel-imports.md) — React rule: bundle-barrel-imports
- [`references/bundle-conditional.md`](references/bundle-conditional.md) — React rule: bundle-conditional
- [`references/bundle-defer-third-party.md`](references/bundle-defer-third-party.md) — React rule: bundle-defer-third-party
- [`references/bundle-dynamic-imports.md`](references/bundle-dynamic-imports.md) — React rule: bundle-dynamic-imports
- [`references/bundle-preload.md`](references/bundle-preload.md) — React rule: bundle-preload
- [`references/client-event-listeners.md`](references/client-event-listeners.md) — React rule: client-event-listeners
- [`references/client-localstorage-schema.md`](references/client-localstorage-schema.md) — React rule: client-localstorage-schema
- [`references/client-passive-event-listeners.md`](references/client-passive-event-listeners.md) — React rule: client-passive-event-listeners
- [`references/client-swr-dedup.md`](references/client-swr-dedup.md) — React rule: client-swr-dedup
- [`references/js-batch-dom-css.md`](references/js-batch-dom-css.md) — React rule: js-batch-dom-css
- [`references/js-cache-function-results.md`](references/js-cache-function-results.md) — React rule: js-cache-function-results
- [`references/js-cache-property-access.md`](references/js-cache-property-access.md) — React rule: js-cache-property-access
- [`references/js-cache-storage.md`](references/js-cache-storage.md) — React rule: js-cache-storage
- [`references/js-combine-iterations.md`](references/js-combine-iterations.md) — React rule: js-combine-iterations
- [`references/js-early-exit.md`](references/js-early-exit.md) — React rule: js-early-exit
- [`references/js-flatmap-filter.md`](references/js-flatmap-filter.md) — React rule: js-flatmap-filter
- [`references/js-hoist-regexp.md`](references/js-hoist-regexp.md) — React rule: js-hoist-regexp
- [`references/js-index-maps.md`](references/js-index-maps.md) — React rule: js-index-maps
- [`references/js-length-check-first.md`](references/js-length-check-first.md) — React rule: js-length-check-first
- [`references/js-min-max-loop.md`](references/js-min-max-loop.md) — React rule: js-min-max-loop
- [`references/js-request-idle-callback.md`](references/js-request-idle-callback.md) — React rule: js-request-idle-callback
- [`references/js-set-map-lookups.md`](references/js-set-map-lookups.md) — React rule: js-set-map-lookups
- [`references/js-tosorted-immutable.md`](references/js-tosorted-immutable.md) — React rule: js-tosorted-immutable
- [`references/rendering-activity.md`](references/rendering-activity.md) — React rule: rendering-activity
- [`references/rendering-animate-svg-wrapper.md`](references/rendering-animate-svg-wrapper.md) — React rule: rendering-animate-svg-wrapper
- [`references/rendering-conditional-render.md`](references/rendering-conditional-render.md) — React rule: rendering-conditional-render
- [`references/rendering-content-visibility.md`](references/rendering-content-visibility.md) — React rule: rendering-content-visibility
- [`references/rendering-hoist-jsx.md`](references/rendering-hoist-jsx.md) — React rule: rendering-hoist-jsx
- [`references/rendering-hydration-no-flicker.md`](references/rendering-hydration-no-flicker.md) — React rule: rendering-hydration-no-flicker
- [`references/rendering-hydration-suppress-warning.md`](references/rendering-hydration-suppress-warning.md) — React rule: rendering-hydration-suppress-warning
- [`references/rendering-resource-hints.md`](references/rendering-resource-hints.md) — React rule: rendering-resource-hints
- [`references/rendering-script-defer-async.md`](references/rendering-script-defer-async.md) — React rule: rendering-script-defer-async
- [`references/rendering-svg-precision.md`](references/rendering-svg-precision.md) — React rule: rendering-svg-precision
- [`references/rendering-usetransition-loading.md`](references/rendering-usetransition-loading.md) — React rule: rendering-usetransition-loading
- [`references/rerender-defer-reads.md`](references/rerender-defer-reads.md) — React rule: rerender-defer-reads
- [`references/rerender-dependencies.md`](references/rerender-dependencies.md) — React rule: rerender-dependencies
- [`references/rerender-derived-state-no-effect.md`](references/rerender-derived-state-no-effect.md) — React rule: rerender-derived-state-no-effect
- [`references/rerender-derived-state.md`](references/rerender-derived-state.md) — React rule: rerender-derived-state
- [`references/rerender-functional-setstate.md`](references/rerender-functional-setstate.md) — React rule: rerender-functional-setstate
- [`references/rerender-lazy-state-init.md`](references/rerender-lazy-state-init.md) — React rule: rerender-lazy-state-init
- [`references/rerender-memo-with-default-value.md`](references/rerender-memo-with-default-value.md) — React rule: rerender-memo-with-default-value
- [`references/rerender-memo.md`](references/rerender-memo.md) — React rule: rerender-memo
- [`references/rerender-move-effect-to-event.md`](references/rerender-move-effect-to-event.md) — React rule: rerender-move-effect-to-event
- [`references/rerender-no-inline-components.md`](references/rerender-no-inline-components.md) — React rule: rerender-no-inline-components
- [`references/rerender-simple-expression-in-memo.md`](references/rerender-simple-expression-in-memo.md) — React rule: rerender-simple-expression-in-memo
- [`references/rerender-split-combined-hooks.md`](references/rerender-split-combined-hooks.md) — React rule: rerender-split-combined-hooks
- [`references/rerender-transitions.md`](references/rerender-transitions.md) — React rule: rerender-transitions
- [`references/rerender-use-deferred-value.md`](references/rerender-use-deferred-value.md) — React rule: rerender-use-deferred-value
- [`references/rerender-use-ref-transient-values.md`](references/rerender-use-ref-transient-values.md) — React rule: rerender-use-ref-transient-values
- [`references/server-after-nonblocking.md`](references/server-after-nonblocking.md) — React rule: server-after-nonblocking
- [`references/server-auth-actions.md`](references/server-auth-actions.md) — React rule: server-auth-actions
- [`references/server-cache-lru.md`](references/server-cache-lru.md) — React rule: server-cache-lru
- [`references/server-cache-react.md`](references/server-cache-react.md) — React rule: server-cache-react
- [`references/server-dedup-props.md`](references/server-dedup-props.md) — React rule: server-dedup-props
- [`references/server-hoist-static-io.md`](references/server-hoist-static-io.md) — React rule: server-hoist-static-io
- [`references/server-no-shared-module-state.md`](references/server-no-shared-module-state.md) — React rule: server-no-shared-module-state
- [`references/server-parallel-fetching.md`](references/server-parallel-fetching.md) — React rule: server-parallel-fetching
- [`references/server-parallel-nested-fetching.md`](references/server-parallel-nested-fetching.md) — React rule: server-parallel-nested-fetching
- [`references/server-serialization.md`](references/server-serialization.md) — React rule: server-serialization
- [`references/react-view-transitions.md`](references/react-view-transitions.md) — React View Transitions API (<ViewTransition>) animations guide

---

_Adapted from vercel-labs/agent-skills (MIT License)._
