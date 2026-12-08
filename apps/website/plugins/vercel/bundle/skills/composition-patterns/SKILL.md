---
name: composition-patterns
description: Guides scalable React component architecture using compound components, explicit variants, and context-backed state rather than proliferating boolean props.
license: MIT
---

# React Composition Patterns

Adapted from the official Vercel Agent Skills repository (`https://github.com/vercel-labs/agent-skills`, MIT License, Copyright Vercel, Inc.).

## Core Principles

- **Replace boolean prop sprawl with composition**: When a component accumulates mutually exclusive flags (`isCompact`, `withFooter`, `showBackButton`), split structural regions into composable subparts or explicit named variants.
- **Compound components with narrow context**: Share coordinated state (active tab, open state, selection) through an internal context provider and expose focused subcomponents (`Root`, `Trigger`, `Content`) that forward native host props and refs.
- **Decouple state from presentation**: Keep state transitions inside a hook or provider while allowing callers to render custom triggers, layouts, or extra actions without fork-and-patch wrappers.
- **Prefer explicit children over opaque render-prop mazes**: Use `children` for layout composition and reserve render props for cases where child markup genuinely depends on internal computed state.
