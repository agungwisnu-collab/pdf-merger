# Omni PDF Design System (Master Specification)

**Design Read:** Functional PDF document utility and cryptographic verification suite for everyday business and administrative workflows, built with a calm Paper and Ink monochrome utility language (Linear / Vercel / Stripe Docs discipline).

**Dials:** `DESIGN_VARIANCE: 6` (asymmetric 2-column tool layouts, left-aligned headers) | `MOTION_INTENSITY: 3` (crisp 150ms tactile transitions, reduced-motion safe) | `VISUAL_DENSITY: 5` (tool workspace visible above the fold, hairline grouping over nested cards).

---

## 1. Color System (Paper & Ink + Single Functional Accent)

Zero decorative gradients, zero mesh blobs, zero pastel rainbow icon boxes. Neutral Zinc surfaces carry 95% of the interface; semantic color appears only where state demands it.

### Light Mode
| Role | Hex | CSS Variable | Notes |
|------|-----|--------------|-------|
| Canvas | `#FAFAFA` | `--bg-body` | Soft paper canvas |
| Surface | `#FFFFFF` | `--bg-card` | Primary panels, inputs on focus |
| Subtle Surface | `#F4F4F5` | `--bg-subtle` | Segmented tracks, metadata stripes |
| Hairline Border | `#E4E4E7` | `--border-subtle` | Dividers, rows |
| Strong Border | `#D4D4D8` | `--border-card` | Panel outlines, inputs |
| Ink Primary | `#09090B` | `--text-main` | Headings, body, primary values |
| Ink Muted | `#52525B` | `--text-muted` | Contrast > 7.0:1 on white |
| Ink Subtle | `#71717A` | `--text-subtle` | Captions, hints (Contrast > 4.6:1) |
| Primary Action | `#18181B` | `--primary` | Solid ink CTA with `#FFFFFF` text |
| Interactive Accent | `#1D4ED8` | `--secondary` | Links, focus rings, active borders |
| Verified / Valid | `#15803D` | `--success` | Reserved for valid crypto/save state |
| Error / Invalid | `#B91C1C` | `--danger` | Reserved for invalid state and errors |
| Warning | `#B45309` | `--warning` | Local preview / caution state |

### Dark Mode
| Role | Hex | CSS Variable | Notes |
|------|-----|--------------|-------|
| Canvas | `#09090B` | `--bg-body` | Deep charcoal (never pure `#000000`) |
| Surface | `#111113` | `--bg-card` | Elevated tool panels |
| Subtle Surface | `#18181B` | `--bg-subtle` | Recessed tracks |
| Hairline Border | `#27272A` | `--border-subtle` | Crisp dark dividers |
| Strong Border | `#3F3F46` | `--border-card` | Interactive boundaries |
| Ink Primary | `#FAFAFA` | `--text-main` | Primary text |
| Ink Muted | `#A1A1AA` | `--text-muted` | Contrast > 7.2:1 on `#111113` |
| Primary Action | `#FAFAFA` | `--primary` | High-contrast inverted CTA (`#09090B` text) |
| Interactive Accent | `#60A5FA` | `--secondary` | Links, monospace codes (`#93C5FD` on subtle) |
| Verified / Valid | `#22C55E` | `--success` | Valid cryptographic state |
| Error / Invalid | `#F87171` | `--danger` | Invalid state and errors |

---

## 2. Typography

- **UI Sans:** `Geist`, system-ui, -apple-system, sans-serif (weights 400, 500, 600, 700).
- **Technical Mono:** `Geist Mono`, ui-monospace, monospace (used strictly for Signature IDs, SHA-256 hashes, and pixel coordinates).
- **Headings:** Left-aligned by default, tight tracking (`-0.025em`), compact scale (`1.5rem` to `1.85rem` for tool pages so the workspace begins immediately above the fold).
- **Body Measure:** `max-width: 62ch`, `line-height: 1.55`.
- **Copy Discipline:** Zero em-dashes, zero marketing fluff, plain functional Indonesian.

---

## 3. Shape & Elevation Lock

Pick ONE corner-radius system and enforce it strictly across every component:

- **Panels & Dropzones:** `8px` (`--radius-panel`)
- **Buttons, Inputs & Tabs:** `6px` (`--radius-control`)
- **Technical Status Tags:** `4px` (`--radius-tag`)
- **Pill Shapes (`999px`):** Banned for marketing kickers, steppers, and feature tags.
- **Elevation:** Flat surfaces with `1px solid var(--border-subtle)` by default. Use `--shadow-sm` only for popovers/dropdowns or active segmented tabs.

---

## 4. Iconography (Phosphor Icons)

- **Single Library:** `@phosphor-icons/web@2.1.1` (`regular` weight, class `ph ph-*`).
- **Zero Structural Emojis:** Do not use emojis for navigation, buttons, or headings.
- **Zero Hand-Rolled SVG Paths:** Use official Phosphor glyphs (`aria-hidden="true"` when adjacent to visible text).
- **Consistent Sizing:** `16px` inside buttons/tabs/nav, `20px` for section anchors, `28px` inside dropzones.

---

## 5. Layout Discipline (Anti-AI Rules)

1. **Tool-First Above the Fold:** Compact left-aligned tool header (max 2 elements: title + single companion link on right). No centered hero, no kicker pill badges, no floating steppers eating vertical space.
2. **Asymmetric 2-Column Workspace:** Pair primary interactive surface (`1.45fr`) with a quiet hairline specification or control column (`1fr`) separated by whitespace and `1px` borders, not stacked card boxes.
3. **Zero 3-Equal-Cards Rows:** Never place three identical feature cards side by side. For multi-mode tools (like QR verification), use a single focused workspace with a clean segmented mode switcher.
4. **Hairline Data Lists Over Boxed Grids:** Render audit metadata as a clean border-divided specification table (`border-top` / `border-bottom` hairlines), not cards inside cards.
5. **Accessible Interaction:** Min `40px-44px` control height, visible `:focus-visible` ring, inline field errors (`aria-invalid` + `aria-describedby`), keyboard/button alternatives for drag actions, and `prefers-reduced-motion` support.
