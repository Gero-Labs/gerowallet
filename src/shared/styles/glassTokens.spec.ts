import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Pin the dark palette and check the matching light theme.
const read = (name: string): string => readFileSync(join(__dirname, name), 'utf8');
const tokens = read('tokens.css');
const glassCss = read('liquid-glass.css');
const glassScss = read('_glass.scss');
const baseline = read('baseline.css');
const compat = read('vuetify-compat.css');

const block = (selector: string): string => {
  const at = tokens.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return tokens.slice(at, tokens.indexOf('\n}', at));
};
const darkBlock = block(':root');
const lightBlock = block(":root[data-theme='light']");
const valueIn = (text: string, name: string): string | undefined =>
  (text.match(new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'm')) || [])[1]?.trim();

const DARK_LITERALS: Record<string, string> = {
  '--g-glass-chrome-fill': 'rgba(255, 255, 255, 0.012)',
  '--g-glass-chrome-solid': 'rgba(0, 0, 0, 0.96)',
  '--g-glass-overlay-sheen':
    'linear-gradient(135deg, rgba(255, 255, 255, 0.07) 0%, rgba(255, 255, 255, 0.015) 45%, rgba(255, 255, 255, 0.04) 100%)',
  '--g-glass-overlay-fill': 'rgba(18, 21, 28, 0.68)',
  '--g-glass-overlay-highlight': 'rgba(255, 255, 255, 0.22)',
  '--g-glass-shade': 'rgba(255, 255, 255, 0.04)',
  '--g-glass-solid': 'rgba(18, 21, 28, 0.98)',
  '--g-glass-popover-fill': 'rgba(18, 21, 28, 0.97)',
  '--g-panel-frost': 'rgba(0, 0, 0, 0.4)',
  '--g-surface': '#0C0E12',
  '--g-raised': '#12151B',
  '--g-glass-liquid-sheen':
    'linear-gradient(135deg, rgba(255, 255, 255, 0.10) 0%, rgba(255, 255, 255, 0.02) 45%, rgba(255, 255, 255, 0.06) 100%)',
  '--g-glass-liquid-fill': 'rgba(12, 15, 21, 0.42)',
  '--g-glass-highlight': 'rgba(255, 255, 255, 0.24)',
  '--g-shimmer': 'rgba(255, 255, 255, 0.06)',
  '--g-scrollbar-hover': 'rgba(255, 255, 255, 0.22)',
  '--g-chip-neutral': 'rgb(85, 85, 85)',
};

// Modal scrims: dark was --g-canvas (#000000) or `black`; light must stay a dark
// ink, never the white canvas. Vuetify applies its own scrim opacity.
const SCRIM_DARK = '#000';
const SCRIM_SITES = [
  '../dialogs/BaseDialog.vue',
  '../../sidepanel/components/perps/TwapOrderDialog.vue',
  '../../modules/help/HelpSupportAction.vue',
];

// Covers: overlays whose own content (a form, QR instructions, a camera scanner)
// is drawn ON the scrim. Dark keeps the black they rendered with (Vuetify's #000
// default or --g-scrim); light needs a pale cover so the ink text stays readable.
const COVER_SITES = [
  '../../modules/navigation/dialogs/BackupWalletDialog.vue',
  '../../popup/modules/views/SignTx.vue',
  '../../popup/modules/views/DappSignData.vue',
  '../../popup/modules/views/BitcoinSignPsbt.vue',
];

// Any color literal: rgb()/rgba()/hsl()/hsla() or a hex.
const COLOR_LITERAL = /(?:rgba?|hsla?)\(\s*\d|#[0-9a-f]{3,8}\b/i;

describe('glass and base-style theme tokens', () => {
  it.each(Object.entries(DARK_LITERALS))('%s keeps its dark value', (name, literal) => {
    expect(valueIn(darkBlock, name)).toBe(literal);
  });

  it.each(Object.keys(DARK_LITERALS))('%s has a light value of its own', (name) => {
    const light = valueIn(lightBlock, name);
    expect(light).toBeDefined();
    expect(light).not.toBe(DARK_LITERALS[name]);
  });

  it.each(Object.keys(DARK_LITERALS))('%s is read by a material or base style', (name) => {
    expect([glassCss, glassScss, baseline, compat].some((f) => f.includes(`var(${name})`))).toBe(true);
  });

  it.each([
    ['liquid-glass.css', glassCss],
    ['_glass.scss', glassScss],
  ])('%s holds no color literal', (_name, text) => {
    const offenders = text.split('\n').filter((line) => COLOR_LITERAL.test(line));
    expect(offenders).toEqual([]);
  });

  it('baseline and vuetify-compat hold no neutral literal', () => {
    for (const text of [baseline, compat]) {
      expect(text).not.toMatch(/rgba?\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0|85\s*,\s*85\s*,\s*85)\b/);
    }
  });

  it('--g-scrim keeps the dark black and is a dark ink in light', () => {
    expect(valueIn(darkBlock, '--g-scrim')).toBe(SCRIM_DARK);
    expect(valueIn(lightBlock, '--g-scrim')).toBe('#0F1A24');
  });

  it.each(SCRIM_SITES)('%s dims with --g-scrim', (path) => {
    const text = read(path);
    expect(text).not.toMatch(/scrim="(?:var\(--g-canvas\)|black)"/);
    expect(text).toContain('scrim="var(--g-scrim)"');
  });

  it('--g-scrim-cover keeps the dark black and is a pale cover in light', () => {
    expect(valueIn(darkBlock, '--g-scrim-cover')).toBe(SCRIM_DARK);
    expect(valueIn(lightBlock, '--g-scrim-cover')).toBe('#F6F8FA');
  });

  it.each(COVER_SITES)('%s covers with --g-scrim-cover', (path) => {
    const text = read(path);
    expect(text).not.toContain('scrim="var(--g-scrim)"');
    expect(text).toContain('scrim="var(--g-scrim-cover)"');
    expect(text).not.toMatch(/scrimText/);
  });

  it('class and mixin of each material read the same tokens', () => {
    // [mixin, tokens, has a class form] — the tier states exist as mixins only.
    const pairs: Array<[string, string[], boolean]> = [
      ['g-glass-panel', ['--g-panel-fill', '--g-panel-filter'], true],
      ['g-glass-tier', ['--g-raised'], true],
      ['g-glass-tier-hover', ['--g-overlay'], false],
      ['g-glass-tier-active', ['--g-accent', '--g-raised'], false],
      ['g-glass-overlay', ['--g-glass-overlay-sheen', '--g-glass-overlay-fill', '--g-glass-solid'], true],
      ['g-glass-chrome', ['--g-glass-chrome-fill', '--g-glass-chrome-solid'], true],
    ];
    for (const [mixin, names, hasClass] of pairs) {
      const at = glassScss.indexOf(`@mixin ${mixin}(`);
      expect(at, mixin).toBeGreaterThan(-1);
      const body = glassScss.slice(at, glassScss.indexOf('\n}', at));
      for (const name of names) {
        expect(body, `${mixin} ${name}`).toContain(`var(${name})`);
        if (hasClass) expect(glassCss, `liquid-glass.css ${name}`).toContain(`var(${name})`);
      }
    }
  });
});

// Concentric corners: a rounded shape nested in another takes the container's radius minus the
// gap between their edges (never below --g-r-nested-min). Containers publish it as --g-r-in;
// nested cards and fields read it, and it is a card's radius outside any container.
describe('card surfaces and concentric corners', () => {
  const rule = (text: string, selector: string): string => {
    const at = text.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return text.slice(at, text.indexOf('}', at));
  };
  const mixin = (name: string): string => {
    const at = glassScss.search(new RegExp(`@mixin ${name}(?=[(\\s])`));
    expect(at, name).toBeGreaterThan(-1);
    return glassScss.slice(at, glassScss.indexOf('\n}', at));
  };

  it('gives primary cards and tables the same frost in both themes', () => {
    expect(valueIn(lightBlock, '--g-panel-frost')).toBe('rgba(255, 255, 255, 0.6)');
    const root = rule(glassCss, ':root');
    expect(root).toContain('--g-panel-fill: var(--g-panel-frost)');
    expect(root).toContain('--g-panel-filter: blur(20px) saturate(1.8)');
    const panels = ['.glass-panel', '.liquid-glass', '.liquid-glass-subtle', '.liquid-glass-compact'];
    for (const prefix of ['', '.v-card']) {
      const body = rule(glassCss, panels.map(name => prefix + name).join(',\n'));
      expect(body).toContain('background: var(--g-panel-fill)');
      expect(body).toContain('box-shadow: none');
    }
    expect(rule(glassCss, '.table-frost,\n.v-card.table-frost')).toContain('background: var(--g-panel-fill)');
    const frost = rule(glassCss, [...panels, '.table-frost'].join(',\n'));
    for (const body of [frost, mixin('g-glass-panel')]) {
      expect(body).toContain('backdrop-filter: var(--g-panel-filter)');
      expect(body).toContain('-webkit-backdrop-filter: var(--g-panel-filter)');
      expect(body).not.toMatch(/gradient\(|box-shadow/);
    }
  });

  it('keeps tiers flat and stops nested cards and dialogs from stacking blurs', () => {
    for (const body of [rule(glassCss, '.glass-tier'), rule(glassCss, '.v-card.glass-tier'), mixin('g-glass-tier')]) {
      expect(body).toContain('background: var(--g-tier-fill, var(--g-raised))');
      expect(body).not.toMatch(/backdrop-filter|gradient\(/);
    }
    const nested = rule(glassCss.slice(glassCss.indexOf(':where(.glass-panel')), ') > *');
    for (const body of [nested, mixin('g-flat-panels')]) {
      expect(body).toContain('--g-panel-fill: var(--g-surface)');
      expect(body).toContain('--g-panel-filter: none');
    }
    expect(mixin('g-glass-panel')).toMatch(/> \*\s*\{\s*@include g-flat-panels/);
    expect(mixin('g-glass-tier')).toContain('@include g-flat-panels');
    expect(mixin('g-glass-overlay')).toContain('@include g-flat-panels');
  });

  it('gives lit tiers the glass of a text field, and drops it for the opacity preferences', () => {
    const at = glassCss.indexOf('.glass-tiers-lit {');
    const lit = glassCss.slice(at, glassCss.indexOf('}', at));
    expect(lit).toContain('--g-tier-fill: var(--g-field-glass);');
    expect(lit).toContain('--g-tier-light: var(--g-field-highlight);');
    expect(lit).toContain('--g-tier-rim: var(--g-field-rim);');
    expect(lit).toContain('--g-r-in: var(--g-r-card);');
    const reset = glassCss.slice(glassCss.lastIndexOf('.glass-tiers-lit {'));
    const names = [...lit.matchAll(/(--g-tier-[\w-]+):/g)].map((m) => m[1]);
    for (const name of names) expect(reset, name).toContain(`${name}: initial;`);
  });

  it.each([
    ['@supports not', '--g-surface'],
    ['@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)', '--g-overlay'],
  ])('disables frost for cards and tables under %s', (condition, token) => {
    const at = glassCss.lastIndexOf(condition);
    expect(at).toBeGreaterThan(-1);
    const fallback = rule(glassCss.slice(at), ':root');
    expect(fallback).toContain(`--g-panel-fill: var(${token})`);
    expect(fallback).toContain('--g-panel-filter: none');
  });

  it('has a floor and a card-sized default', () => {
    expect(valueIn(darkBlock, '--g-r-nested-min')).toBe('var(--g-r-chip)');
    expect(valueIn(darkBlock, '--g-r-in')).toBe('var(--g-r-card)');
  });

  it.each([
    ['.glass-overlay,\n.liquid-glass-dialog', 'var(--g-r-sheet)'],
    ['.glass-popover', 'var(--g-r-card)'],
    ['.glass-panel,\n.liquid-glass,\n.liquid-glass-subtle,\n.liquid-glass-compact,\n.glass-liquid', 'var(--g-r-card)'],
  ])('%s publishes its radius minus its inset', (selector, radius) => {
    const body = rule(glassCss.slice(glassCss.indexOf('---- Concentric corners ----')), selector);
    expect(body).toMatch(/--g-inset: var\(--g-s-\d\);/);
    expect(body).toContain(`--g-r-in: max(var(--g-r-nested-min), calc(${radius} - var(--g-inset)));`);
  });

  it('the panel and overlay mixins publish it too, through g-nest', () => {
    expect(mixin('g-nest')).toContain('--g-r-in: max(var(--g-r-nested-min), calc(#{$radius} - var(--g-inset)));');
    expect(mixin('g-glass-panel')).toContain('@include g-nest(var(--g-r-card), var(--g-s-4));');
    expect(mixin('g-glass-overlay')).toContain('@include g-nest(var(--g-r-sheet), var(--g-s-5));');
  });

  it('the tier, a nested container and fields read it', () => {
    expect(rule(glassCss, '.glass-tier')).toContain('border-radius: var(--g-r-in);');
    expect(rule(glassCss, '.v-card.glass-tier')).toContain('border-radius: var(--g-r-in) !important;');
    expect(mixin('g-glass-tier')).toContain('border-radius: var(--g-r-in);');
    expect(glassCss).toMatch(/\.glass-tier\) :is\(\.glass-panel[^{]*\{\s*--g-r-in: inherit;\s*border-radius: var\(--g-r-in\);/);
    expect(compat).toMatch(/\.v-field:is\(\.v-field--variant-outlined[^{]*\{\s*border-radius: var\(--g-r-in\);/);
  });

  it('draws the rim of filled fields above the highlight, so the top edge shows', () => {
    const shadows = [...compat.matchAll(/box-shadow: ([^;]*var\(--g-field-highlight\)[^;]*);/g)].map(([, value]) => value);
    expect(shadows).toEqual(['inset 0 0 0 1px var(--g-field-rim), var(--g-field-highlight)']);
  });

  it('draws the focus and error ring on the outline, which carries the field colour', () => {
    const rings = [...compat.matchAll(/([^{}]*)\{[^{}]*box-shadow: inset[^;]*currentColor[^}]*\}/g)].map(([, selector]) => selector.trim());
    expect(rings).toHaveLength(2);
    for (const selector of rings) expect(selector).toMatch(/> \.v-field__outline$/);
  });

  it('clips the loading bar to the whole field, without blocking clicks on it', () => {
    const [, body] = compat.match(/\.v-field > \.v-field__loader \{([^}]*)\}/) ?? [];
    expect(body).toContain('inset: 0;');
    expect(body).toContain('border-radius: inherit;');
    expect(body).toContain('pointer-events: none;');
  });

  it('no line of an outlined field runs through its floating label', () => {
    // Every rule that shows or colours the notch's top piece leaves out active fields.
    const notchTop = [...compat.matchAll(/^.*\.v-field__outline__notch::before.*$/gm)].map(([line]) => line);
    expect(notchTop.length).toBeGreaterThan(0);
    for (const line of notchTop) expect(line).toContain(':not(.v-field--active)');
    // A shadow on the field itself cannot stop at the notch.
    for (const [, selector, body] of compat.matchAll(/([^{}]*\.v-field--variant-outlined[^{}]*)\{([^}]*)\}/g)) {
      expect(body, selector).not.toContain('box-shadow');
    }
  });
});
