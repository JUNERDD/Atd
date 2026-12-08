---
name: web-design-guidelines
description: Audits web interfaces against Vercel Web Interface Guidelines for accessibility, keyboard navigation, form ergonomics, visual hierarchy, and responsive layout resilience.
license: MIT
---

# Web Interface Guidelines Review

Adapted from the official Vercel Agent Skills repository (`https://github.com/vercel-labs/agent-skills`, MIT License, Copyright Vercel, Inc.).

## Review Checklist

- **Accessibility and semantics**: Use native `<button>`, `<a>`, and form controls instead of clickable `<div>` elements. Ensure every icon-only control has an accessible name and every form input has a visible or programmatically associated label.
- **Keyboard and focus**: Verify logical Tab order, visible focus rings (`focus-visible`), Escape-to-dismiss on overlays, and focus restoration when dialogs close.
- **Forms and feedback**: Preserve user input on validation failure, show inline actionable error messages near the offending field, disable duplicate submission cleanly, and never block paste on password or token fields.
- **Layout and responsiveness**: Prevent horizontal overflow across narrow and wide viewports, truncate or wrap long user-generated strings gracefully, and reserve image/media dimensions to avoid layout shift.
- **Motion and polish**: Respect `prefers-reduced-motion`, keep transitions crisp and purposeful, and maintain clear contrast ratios in both light and dark modes.
