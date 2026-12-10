import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The design system's disabled button (raised fill, muted text, hairline border)
// for every GButton tier and the bare `.geroButton` CTA, disabled or only
// aria-disabled. Rendered before/after in the PR; this pins the rule.
const baseline = readFileSync(join(__dirname, 'baseline.css'), 'utf8');
const gbutton = readFileSync(join(__dirname, '../components/GButton/GButton.vue'), 'utf8');

const ruleFor = (selectorPart: string): string => {
  const at = baseline.indexOf(selectorPart);
  expect(at, selectorPart).toBeGreaterThan(-1);
  return baseline.slice(at, baseline.indexOf('}', at) + 1);
};

describe('disabled buttons', () => {
  it('one rule covers .geroButton and every GButton tier, disabled or aria-disabled', () => {
    const rule = ruleFor(':is(.v-application, .v-overlay-container) .v-btn.geroButton.v-btn--disabled,');
    for (const selector of [
      '.v-btn.geroButton:disabled',
      '.v-btn.geroButton[aria-disabled="true"]:not(.v-btn--loading)',
      '.v-btn.g-btn.v-btn--disabled:not(.v-btn--loading)',
      '.v-btn.g-btn[aria-disabled="true"]:not(.v-btn--loading)',
    ]) expect(rule).toContain(selector);
    expect(rule).toContain('background: var(--g-raised) !important;');
    expect(rule).toContain('color: var(--g-text-3) !important;');
    // Recolours an existing border; never adds one (a disabled button keeps its size).
    expect(rule).toContain('border-color: var(--g-hairline-1);');
    expect(rule).not.toMatch(/\bborder:/);
    // A disabled button keeps the pill but loses the lift.
    expect(rule).toContain('box-shadow: none;');
    // Undoes Vuetify's 26% opacity (its rules sit in a cascade layer, so no flag is needed).
    expect(rule).toContain('opacity: 1;');
  });

  it('the gradient CTA and every tier but tertiary have a border of their own to recolour', () => {
    const cta = ruleFor(':is(.v-application, .v-overlay-container) .v-btn.geroButton {');
    expect(cta).toContain('border: 1px solid var(--g-btn-edge);');
    for (const tier of ['primary', 'destructive']) {
      const at = gbutton.indexOf(`.v-btn.g-btn.g-btn--${tier} {`);
      expect(at, tier).toBeGreaterThan(-1);
      expect(gbutton.slice(at, gbutton.indexOf('}', at))).toContain('border: 1px solid var(--g-btn-edge);');
    }
    expect(gbutton).toMatch(/\.v-btn\.g-btn\.g-btn--secondary \{[^}]*border: 1px solid var\(--g-glass-rim\);/);
  });

  it('draws the hairline inside for the tier without a border (tertiary), so nothing grows', () => {
    const rule = ruleFor(':is(.v-application, .v-overlay-container) .v-btn.g-btn.g-btn--tertiary:is(.v-btn--disabled, [aria-disabled="true"]):not(.v-btn--loading) {');
    expect(rule).toContain('box-shadow: inset 0 0 0 1px var(--g-hairline-1);');
    // Only the borderless tier: a bordered button with an inset hairline too would show two.
    expect(rule).not.toMatch(/geroButton|g-btn--primary|g-btn--secondary|g-btn--destructive/);
  });

  it('a held (aria-disabled) button has no pointer cursor and no press', () => {
    expect(ruleFor(':is(.v-application, .v-overlay-container) .v-btn[aria-disabled="true"] {')).toContain('cursor: default;');
    expect(baseline).toContain('.v-btn:not(.v-tab):not([aria-disabled="true"]):active {');
  });

  it("removes Vuetify's grey overlay on disabled buttons", () => {
    const rule = ruleFor('.v-btn.geroButton:is(.v-btn--disabled, :disabled, [aria-disabled="true"]) .v-btn__overlay');
    expect(rule).toContain('.v-btn.g-btn:is(.v-btn--disabled, [aria-disabled="true"]) .v-btn__overlay');
    expect(rule).toContain('opacity: 0;');
  });

  it('GButton keeps no disabled rule of its own to drift from it', () => {
    expect(gbutton).not.toMatch(/\.v-btn--disabled[^{]*\{/);
  });
});
