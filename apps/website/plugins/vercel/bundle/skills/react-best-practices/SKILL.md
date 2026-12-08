---
name: react-best-practices
description: Applies Vercel Engineering React and Next.js performance guidelines when building, reviewing, or refactoring frontend code, focusing on eliminating request waterfalls, trimming client bundles, and optimizing server-client boundaries.
license: MIT
---

# React and Next.js Best Practices

Adapted from the official Vercel Agent Skills repository (`https://github.com/vercel-labs/agent-skills`, MIT License, Copyright Vercel, Inc.).

## Priority Order

Focus optimization effort where latency impact is highest:

1. **Eliminate async waterfalls (Critical)**
   - Start independent promises immediately and await them together with `Promise.all()` rather than chaining sequential `await` calls.
   - Defer awaiting optional or branch-only data until inside the branch that needs it.
   - Use Suspense boundaries to stream slow subtrees instead of blocking the entire route shell.
2. **Minimize client bundle size (Critical)**
   - Avoid barrel-file imports that pull unused icons or component libraries into client bundles; import directly from leaf modules.
   - Keep heavy formatters, parsers, and markdown/syntax highlighters in Server Components or load them dynamically with `next/dynamic` only when rendered.
   - Defer non-critical third-party analytics and widgets until after hydration.
3. **Optimize Server Component and data boundaries (High)**
   - Serialize only the minimal fields needed by Client Components across the RSC boundary.
   - Deduplicate per-request server fetches with `React.cache()` and avoid redundant client refetches of server-rendered data.
4. **Prevent unnecessary re-renders (Medium)**
   - Derive computed values during render rather than syncing them through `useEffect` + `setState`.
   - Narrow effect dependencies to primitives and use functional state updates when deriving next state from previous state.
