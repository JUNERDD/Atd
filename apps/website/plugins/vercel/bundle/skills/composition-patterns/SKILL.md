---
name: composition-patterns
description: 'Scalable React 19 component composition patterns: compound components, context state interfaces, explicit variants, and zero boolean prop bloat.'
---

# React Composition Patterns

Composition patterns for building flexible, maintainable React components. Avoid
boolean prop proliferation by using compound components, lifting state, and
composing internals. These patterns make codebases easier for both humans and AI
agents to work with as they scale.

## When to Apply

Reference these guidelines when:

- Refactoring components with many boolean props
- Building reusable component libraries
- Designing flexible component APIs
- Reviewing component architecture
- Working with compound components or context providers

## Rule Categories by Priority

| Priority | Category                | Impact | Prefix          |
| -------- | ----------------------- | ------ | --------------- |
| 1        | Component Architecture  | HIGH   | `architecture-` |
| 2        | State Management        | MEDIUM | `state-`        |
| 3        | Implementation Patterns | MEDIUM | `patterns-`     |
| 4        | React 19 APIs           | MEDIUM | `react19-`      |

## Quick Reference

### 1. Component Architecture (HIGH)

- `architecture-avoid-boolean-props` - Don't add boolean props to customize
  behavior; use composition
- `architecture-compound-components` - Structure complex components with shared
  context

### 2. State Management (MEDIUM)

- `state-decouple-implementation` - Provider is the only place that knows how
  state is managed
- `state-context-interface` - Define generic interface with state, actions, meta
  for dependency injection
- `state-lift-state` - Move state into provider components for sibling access

### 3. Implementation Patterns (MEDIUM)

- `patterns-explicit-variants` - Create explicit variant components instead of
  boolean modes
- `patterns-children-over-render-props` - Use children for composition instead
  of renderX props

### 4. React 19 APIs (MEDIUM)

> **⚠️ React 19+ only.** Skip this section if using React 18 or earlier.

- `react19-no-forwardref` - Don't use `forwardRef`; use `use()` instead of `useContext()`

## How to Use

Read individual rule files for detailed explanations and code examples:

```
rules/architecture-avoid-boolean-props.md
rules/state-context-interface.md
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

- [`references/-sections.md`](references/-sections.md) — Composition rule: -sections
- [`references/architecture-avoid-boolean-props.md`](references/architecture-avoid-boolean-props.md) — Composition rule: architecture-avoid-boolean-props
- [`references/architecture-compound-components.md`](references/architecture-compound-components.md) — Composition rule: architecture-compound-components
- [`references/patterns-children-over-render-props.md`](references/patterns-children-over-render-props.md) — Composition rule: patterns-children-over-render-props
- [`references/patterns-explicit-variants.md`](references/patterns-explicit-variants.md) — Composition rule: patterns-explicit-variants
- [`references/react19-no-forwardref.md`](references/react19-no-forwardref.md) — Composition rule: react19-no-forwardref
- [`references/state-context-interface.md`](references/state-context-interface.md) — Composition rule: state-context-interface
- [`references/state-decouple-implementation.md`](references/state-decouple-implementation.md) — Composition rule: state-decouple-implementation
- [`references/state-lift-state.md`](references/state-lift-state.md) — Composition rule: state-lift-state

---

_Adapted from vercel-labs/agent-skills (MIT License)._
