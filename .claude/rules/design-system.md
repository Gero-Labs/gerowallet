---
paths:
  - "src/**/*.vue"
  - "src/**/*.css"
  - "src/**/*.scss"
  - "src/shared/utils/format*.ts"
  - "src/shared/composables/useChainAccent*.ts"
  - "scripts/design/**"
---

## Design System (Gero Design Language)
One token layer, four surfaces, scarce chain accent, motion as feedback, enforced by a ratchet.

### Tokens
- **Canonical source**: `src/shared/styles/tokens.css` (CSS custom properties) mirrored by `src/shared/styles/_tokens.scss` (SCSS vars, auto-injected into every SFC `<style lang="scss">` via `vite.config.mts` `additionalData`). The audit fails if the two drift.
- **Surfaces** (elevation via surface + hairline, never glow): `--g-canvas` #000, `--g-surface` #0C0E12, `--g-raised` #12151B, `--g-overlay` #1A1E26. Hairlines `--g-hairline-1/2/3`. Text tones `--g-text-1/2/3` (never use white text below 0.6 alpha — use `--g-text-3`).
- **Chain accent is the ONLY per-chain color.** `useChainAccent()` (bootstrapped once in `options/App.vue`) is the sole writer of `--g-accent` / `--g-grad-1/2` (+ legacy `--chain-*` aliases). Never hardcode chain hexes; gradients only on sanctioned slots (primary CTA, active nav indicator, chain dot, header hairline).
- **Scale tokens**: radii `--g-r-chip/control/card/sheet/pill`, spacing `--g-s-1..6`, durations `--g-dur-fast/base/slow`, z-ladder `--g-z-sticky/dock/sheet/toast`, `--g-font-ui` / `--g-font-mono`.
- **Baseline** (`src/shared/styles/baseline.css`, loaded after Vuetify): type ramp (`.t-display/.t-title/.t-heading/.t-body*/.t-caption/.t-label`), `.g-num` (tabular), `.g-mono`, `.delta-up`/`.delta-down`, sentence-case buttons, the focus ring, reduced-motion collapse. Vuetify CSS is emitted twice, so overrides that must win a tie are `html`-prefixed — see `project_vuetify_css_cascade` memory.

### Primitives
- `GButton` (four tiers) and the `.geroButton` gradient CTA. `BaseDialog` is THE modal primitive (`size` prop, tokenized surface, esc-to-close, house transition). A dialog's header icon is white on dark and ink on light (`--g-text-0`), never an accent or status color: pass `icon`, or `img` with `img-mono` for a one-color icon or logo; `img` alone is for a picture (an NFT, a multicolor logo). Formatting: import from `src/shared/utils/format.ts` — do NOT fork `formatPrice`/`formatSignedChange`/etc. (the audit counts forks). Deltas use `formatSignedChange()` (glyph carries direction) + `delta-up`/`delta-down`, never a colored chip.
- Use the shared pill shape for `GButton` and `.geroButton`. Secondary buttons use the glass pill. Use `GSegmented` for a small set of mutually exclusive options and `GSlideConfirm` for supported local send confirmations. Device confirmations keep their own button.

### Cards, tables and glass controls
- Use `glass-panel` for primary page cards and `glass-tier` for flat nested cards and tiles. The legacy `liquid-glass`, `-subtle` and `-compact` classes alias the same panel. Nested corners inherit `--g-r-in`.
- The outer card or standalone `table-frost` container provides one translucent fill and blur for its contents. Keep rows, nested panels and tiles flat. Both the classes and the SCSS panel mixin inherit `--g-panel-fill` and `--g-panel-filter`, including the opaque accessibility fallbacks.
- Use `glass-overlay` for dialogs, `glass-chrome` for the frame, `glass-popover` for menus and `glass-liquid` for floating toasts. The moving lens uses SVG filters from `GlassLensDefs`. Resting controls use `glass-pill`. Preserve the reduced motion, reduced transparency and contrast fallbacks.
- Keep the classes in `src/shared/styles/liquid-glass.css` and mixins in `src/shared/styles/_glass.scss` in sync. Put `glass-tiers-lit` on a container to give its nested tiers the text-field glass (welcome showcase, wallet setup steps). Use `g-glass-tier-hover` and `g-glass-tier-active` for interactive nested cards.
- Never write `backdrop-filter` in a component — use the class or `@include g-glass-<material>(<important?>)`; the `backdropFilters` ratchet counts raw occurrences.

### Gates (run before every commit; wired into the pre-commit hook)
```bash
node scripts/design/audit.mjs            # ratchet: 15 metrics vs scripts/design/budgets.json
node scripts/design/audit.mjs --write    # ratchet the budgets DOWN to current (after a net reduction)
node scripts/design/contrast.mjs         # 50 WCAG checks against the real token files
```
- The ratchet only moves down. To RAISE a budget (a token's legitimate first use, a merge): `node scripts/design/audit.mjs --rebaseline --reason="..."` and justify it in the commit message. Metrics include hex/radius/font-size/z-index distinctness, backdropFilters, uppercase, infiniteAnimations, importantCount, lowAlphaText, transitionAll, clickableDivs + outlineNone (a11y floor), and trust-surface tripwires (corruptedMdiNames, formatFnForks).
- **Working rule**: any file you touch leaves the ratchet at or below where you found it. Tokenize the values you pass; if a change is a real token first-use, rebaseline with a reason.

### Motion
Motion is feedback, not decoration. Keep spinners, ~1.4s skeleton shimmers, typing/dot indicators, and status/sync/connection pulses. Delete decorative loops (glow/breathe/float/aurora/color-shift). Durations resolve to `--g-dur-*`; prefer explicit `transition` property lists over `transition: all` (and never comma-list properties with a single trailing duration — that only animates the last one).
