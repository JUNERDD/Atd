---
name: wcag-theme-authoring
description: Design, audit, and repair accessible UI color palettes and Atd 19-token theme files with verified WCAG 2.2 AA (4.5:1) and AAA (7.0:1) contrast across light, dark, and translucent glass surfaces. Use when creating or reviewing themes, design tokens, or color contrast issues.
---

# WCAG Theme Authoring

Build color systems that look cohesive while clearing strict accessibility contrast gates across opaque and translucent surfaces.

## Atd Theme Token Contract

An Atd theme JSON file (`best.atd/themes/<name>.json`) permits ONLY three top-level keys: `light`, `dark`, and `panelBackground`.

### Allowed Color Tokens (19 total)

- **Opaque (`#rrggbb` only — 16 tokens)**: `background`, `foreground`, `card`, `popover`, `primary`, `primary-foreground`, `secondary`, `muted`, `muted-foreground`, `accent`, `destructive`, `chart-1`, `chart-2`, `chart-3`, `chart-4`, `chart-5`.
- **Optional Alpha (`#rrggbb` or `#rrggbbaa` — 3 tokens)**: `border`, `input`, `ring`.
- **Followers**: `card-foreground`, `popover-foreground`, `secondary-foreground`, and `accent-foreground` automatically inherit `foreground`, so never declare them as separate tokens.

### Panel Background Suggestion

```json
"panelBackground": {
  "tint": "neutral | graphite | blue | purple | green | sand | rose | accent",
  "tone": { "light": 248, "dark": 24 }
}
```

- `tone.light` must be an integer `224..255`; `tone.dark` must be an integer `0..64`.

## Contrast Requirements (WCAG 2.2)

Compute relative luminance `L = 0.2126*R + 0.7152*G + 0.0722*B` (linearized sRGB) and contrast ratio `(max(L1, L2) + 0.05) / (min(L1, L2) + 0.05)`.

Verify EVERY pair in BOTH `light` and `dark`:

1. `foreground` over `background`, `card`, `popover`, `secondary`, `muted`, `accent`, and opaque panel tone (`>= 4.5:1` AA, `>= 7.0:1` AAA).
2. `muted-foreground` over `background`, `card`, `popover`, `muted`, and translucent panel floor (`>= 4.5:1` AA, `>= 7.0:1` AAA).
   - **Translucent glass floor rule**: keep light `muted-foreground` at least as dark as `#636363` (`L <= 0.125`) and dark `muted-foreground` at least as light as `#b4b4b4` (`L >= 0.456`), otherwise glass vibrancy reduces contrast below 4.5:1.
3. `primary-foreground` over `primary` (`>= 4.5:1` AA, `>= 7.0:1` AAA).
4. `destructive` over `background` (`>= 4.5:1` for inline error text).

## Authoring Workflow

1. Choose neutral canvas steps (`background`, `card`, `secondary`, `muted`) first with clean lightness separation (4–8% delta between layers).
2. Lock `foreground` and `muted-foreground` to clear the translucent glass floor before tuning hue saturation.
3. Tune `primary` and `destructive` lightness (keep hue constant, shift lightness only) until `primary-foreground` meets >= 4.5:1.
4. Set subtle alpha borders (`14`–`24` hex alpha for standard themes, `4d`–`66` for high-contrast).
5. Always verify every pair programmatically before shipping.
