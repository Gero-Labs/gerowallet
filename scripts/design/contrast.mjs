// WCAG contrast gate for the token palette. Fails (exit 1) if any pair
// drops below its threshold. Policy: text-1/text-2 must be AA-normal
// (4.5:1) on every surface; text-3 is captions/labels only, so it must be
// AA-normal on canvas/surface and AA-large (3:1) on raised/overlay;
// on-grad text must be AA-normal on both gradient stops.
//
// The palette is PARSED from the real sources -- src/shared/styles/tokens.css
// and src/config/themes.ts -- never copied here. A hardcoded copy would let a
// contrast regression edited into the actual token files sail through green,
// which would make this gate theatre. An unparseable or missing token is a
// hard failure, not a silent skip.
import { readFileSync } from 'node:fs';

const TOKENS = readFileSync('src/shared/styles/tokens.css', 'utf8');
const THEMES = readFileSync('src/config/themes.ts', 'utf8');

// Dark tokens live in `:root { ... }`, light ones in `:root[data-theme='light'] { ... }`.
// Each theme is read from its own block, so a missing light token is a hard failure
// and can never fall back to the dark value.
function block(theme) {
  const open = theme === 'light' ? ":root\\[data-theme='light'\\]" : ':root';
  const m = TOKENS.match(new RegExp(`^${open}\\s*\\{([\\s\\S]*?)^\\}`, 'm'));
  if (!m) { console.error(`FATAL: ${theme} token block not found in tokens.css`); process.exit(2); }
  return m[1];
}
const BLOCKS = { dark: block('dark'), light: block('light') };
function tok(name, theme = 'dark', depth = 0) {
  const m = BLOCKS[theme].match(new RegExp(`^\\s*--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`, 'm'));
  if (m) return m[1];
  // A token may alias another one (`--g-pending: var(--g-warning)`): follow it.
  const alias = BLOCKS[theme].match(new RegExp(`^\\s*--${name}:\\s*var\\(--([a-z0-9-]+)\\)\\s*;`, 'm'));
  if (alias && depth < 3) return tok(alias[1], theme, depth + 1);
  console.error(`FATAL: --${name} not found (or not a 6-digit hex) in the ${theme} block of tokens.css`);
  process.exit(2);
}
function chain(key) {
  const m = THEMES.match(
    new RegExp(`${key}:\\s*\\{\\s*accent:\\s*'(#[0-9a-fA-F]{6})',\\s*gradient1:\\s*'(#[0-9a-fA-F]{6})',\\s*gradient2:\\s*'(#[0-9a-fA-F]{6})'(?:,\\s*onGrad:\\s*'(#[0-9a-fA-F]{6})')?`),
  );
  if (!m) { console.error(`FATAL: chainAccents.${key} not parseable from src/config/themes.ts`); process.exit(2); }
  // The entry's `light` object (accent, UI gradient stops, optional onGrad) follows
  // the dark fields inside the same entry; nothing before it closes a brace.
  const l = THEMES.match(
    new RegExp(`${key}:\\s*\\{[^}]*?light:\\s*\\{\\s*accent:\\s*'(#[0-9a-fA-F]{6})',\\s*gradient1:\\s*'(#[0-9a-fA-F]{6})',\\s*gradient2:\\s*'(#[0-9a-fA-F]{6})'(?:,\\s*onGrad:\\s*'(#[0-9a-fA-F]{6})')?`),
  );
  if (!l) { console.error(`FATAL: chainAccents.${key}.light not parseable from src/config/themes.ts`); process.exit(2); }
  // onGrad is optional per chain; a chain without it inherits the global token.
  const onGrad = m[4] || tok('g-on-grad');
  return {
    accent: m[1], gradient1: m[2], gradient2: m[3], onGrad,
    // In light the CTA keeps the chain's own gradient, and its text unless light overrides it.
    light: { accent: l[1], uiGradient1: l[2], uiGradient2: l[3], onGrad: l[4] || onGrad },
  };
}

const T = {
  canvas: tok('g-canvas'), surface: tok('g-surface'), raised: tok('g-raised'), overlay: tok('g-overlay'),
  text1: tok('g-text-1'), text2: tok('g-text-2'), text3: tok('g-text-3'),
  accent: tok('g-accent'), onGrad: tok('g-on-grad'), grad1: tok('g-grad-1'), grad2: tok('g-grad-2'),
  error: tok('g-error'), success: tok('g-success'), warning: tok('g-warning'), info: tok('g-info'),
};

// EVERY chain's flat accent and gradient stops are used as text/focus/CTA-text
// backing across all surfaces, so all get checked. Read from themes.ts, so a
// new or edited chain palette is covered automatically.
const cardano = chain('cardano'), bitcoin = chain('bitcoin'), midnight = chain('midnight'), solana = chain('solana');
const CHAIN = {
  cardanoAccent: cardano.accent, bitcoinAccent: bitcoin.accent, midnightAccent: midnight.accent, solanaAccent: solana.accent,
};
const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = (hex) => {
  const n = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const checks = [];
// Surfaces, text and semantic colors are checked per theme. Chain accents and
// gradients are checked below, per theme.
function themeChecks(theme, TT, withAccent) {
  const label = `[${theme}] `;
  // Dark keeps its accepted relaxed floors; light holds everything to AA-normal (4.5:1).
  const light = theme === 'light';
  const semMin = light ? 4.5 : 3.0;
  for (const s of ['canvas', 'surface', 'raised', 'overlay']) {
    checks.push([`${label}text1 on ${s}`, TT.text1, TT[s], 4.5]);
    checks.push([`${label}text2 on ${s}`, TT.text2, TT[s], 4.5]);
    checks.push([`${label}text3 on ${s}`, TT.text3, TT[s], !light && (s === 'raised' || s === 'overlay') ? 3.0 : 4.5]);
    for (const sem of withAccent ? ['error', 'success', 'warning', 'info', 'accent'] : ['error', 'success', 'warning', 'info']) {
      checks.push([`${label}${sem} on ${s}`, TT[sem], TT[s], semMin]); // semantic text is >=13px/500 or paired with a glyph
    }
  }
}
themeChecks('dark', T, true);
const L = {};
for (const [k, n] of Object.entries({
  canvas: 'g-canvas', surface: 'g-surface', raised: 'g-raised', overlay: 'g-overlay',
  text1: 'g-text-1', text2: 'g-text-2', text3: 'g-text-3',
  error: 'g-error', success: 'g-success', warning: 'g-warning', info: 'g-info',
})) L[k] = tok(n, 'light');
themeChecks('light', L, false);
// Component neutrals: in dark they are the exact white/grey literals the components
// carried (alpha or not, so not checked here); in light they are solid and must be
// AA-normal text, or 3:1 for the muted icon, on every light surface.
for (const [name, min] of [
  ['g-text-0', 4.5], ['g-text-a87', 4.5], ['g-text-a70', 4.5], ['g-text-a50', 4.5],
  ['g-text-label', 4.5], ['g-note-text-success', 4.5], ['g-note-text-error', 4.5],
  ['g-text-soft', 4.5], ['g-text-cool', 4.5], ['g-text-muted', 4.5], ['g-text-dim', 4.5],
  ['g-text-a80', 4.5], ['g-text-a55', 4.5], ['g-text-a45', 4.5], ['g-text-a35', 4.5],
  ['g-icon-muted', 3.0],
  ['g-risk-high', 4.5], ['g-risk-medium', 4.5], ['g-risk-low', 4.5], ['g-perps-muted', 4.5],
  ['g-text-a85', 4.5], ['g-text-a40', 4.5], ['g-text-snow', 4.5], ['g-text-pale', 4.5],
  ['g-text-flat', 4.5], ['g-cyan-text', 4.5], ['g-link-hover', 4.5], ['g-dust-text', 4.5],
  ['g-icon-faint', 3.0],
  ['g-text-a60', 4.5], ['g-success-soft', 4.5], ['g-chart-cyan-axis', 4.5], ['g-chart-amber-axis', 4.5],
  ['g-icon-dim', 3.0], ['g-dust-gold', 4.5], ['g-dust-gold-hi', 4.5], ['g-cyan-icon', 3.0],
  ['g-pending', 4.5], ['g-dust-pale', 4.5], ['g-error-bright', 4.5], ['g-perps-up', 4.5], ['g-perps-down', 4.5], ['g-dust-warm', 4.5], ['g-search-heading', 4.5], ['g-perps-faint', 4.5], ['g-danger-soft', 4.5], ['g-seed-index', 4.5], ['g-snek-lime', 3],
  ['g-cyan-bright', 3.0],
]) {
  const hex = tok(name, 'light');
  for (const s of ['canvas', 'surface', 'raised', 'overlay']) checks.push([`[light] ${name} on ${s}`, hex, L[s], min]);
}
// Covers (--g-scrim-cover) carry their own text (an unlock form, Keystone QR
// instructions, the camera scanner): in light that ink text must read on the cover.
const cover = tok('g-scrim-cover', 'light');
for (const [name, hex] of [['text1', L.text1], ['text2', L.text2], ['text3', L.text3], ['g-text-0', tok('g-text-0', 'light')], ['g-text-a50', tok('g-text-a50', 'light')]]) {
  checks.push([`[light] ${name} on scrim-cover`, hex, cover, 4.5]);
}
// The non-member avatar fill carries a white glyph.
checks.push(['[light] white on fill-grey', '#FFFFFF', tok('g-fill-grey', 'light'), 4.5]);
// The ribbon label sits on the error color; light's darker error needs white.
checks.push(['[light] ribbon-text on error', tok('g-ribbon-text', 'light'), L.error, 4.5]);
// The destructive button is a solid --g-error fill: its label is AA-normal in both themes.
checks.push(['[dark] on-error on error', tok('g-on-error'), T.error, 4.5]);
checks.push(['[light] on-error on error', tok('g-on-error', 'light'), L.error, 4.5]);
// Completed Send steps use a canvas-colored check on the success fill.
for (const theme of ['dark', 'light']) {
  checks.push([`[${theme}] check on success`, tok('g-canvas', theme), tok('g-success', theme), 3.0]);
}
checks.push(['onGrad on grad1', T.onGrad, T.grad1, 4.5]);
checks.push(['onGrad on grad2', T.onGrad, T.grad2, 4.5]);
// The light block's first frame (before useChainAccent runs) must be what
// accentFor(cardano, 'light') writes: the CTA on the chain's own pair, the darker stops on
// the UI parts only. A drift showed a darker CTA with dark text (4.9:1) on the first frame.
{
  const lightOnGrad = /^\s*--g-on-grad:/m.test(BLOCKS.light) ? tok('g-on-grad', 'light') : T.onGrad;
  const ff = { grad1: tok('g-grad-1', 'light'), grad2: tok('g-grad-2', 'light'), ui1: tok('g-grad-ui-1', 'light'), ui2: tok('g-grad-ui-2', 'light') };
  checks.push(['[light] onGrad on first-frame grad1', lightOnGrad, ff.grad1, 4.5]);
  checks.push(['[light] onGrad on first-frame grad2', lightOnGrad, ff.grad2, 4.5]);
  const want = { grad1: cardano.gradient1, grad2: cardano.gradient2, ui1: cardano.light.uiGradient1, ui2: cardano.light.uiGradient2 };
  for (const k of Object.keys(want)) {
    if (ff[k].toLowerCase() !== want[k].toLowerCase()) {
      console.error(`FATAL: light first-frame ${k} is ${ff[k]} in tokens.css but accentFor(cardano, 'light') writes ${want[k]}`);
      process.exit(2);
    }
  }
}
for (const s of ['canvas', 'surface', 'raised', 'overlay']) {
  for (const [name, hex] of Object.entries(CHAIN)) {
    if (name.endsWith('Accent')) checks.push([`${name} on ${s}`, hex, T[s], 3.0]);
  }
}
// CTA text must survive every chain's gradient stops, in both themes, using
// THAT chain's own on-grad color (Midnight uses white on its purple gradient).
// Light chain accents. The flat accent is text (links, active tab labels), so it
// is AA-normal on every light surface. The UI gradient stops (--g-grad-ui-1/2:
// tab indicator, header hairline, progress) are non-text parts drawn on any
// surface, so each is 3:1 on every light surface. The CTA keeps the chain's own
// gradient in light, so its text is checked on those stops again with light's on-grad.
const CHAINS = { cardano, bitcoin, midnight, solana };
for (const [ck, c] of Object.entries(CHAINS)) {
  for (const s of ['canvas', 'surface', 'raised', 'overlay']) {
    checks.push([`[light] ${ck}Accent on ${s}`, c.light.accent, L[s], 4.5]);
    checks.push([`[light] ${ck}GradUi1 on ${s}`, c.light.uiGradient1, L[s], 3.0]);
    checks.push([`[light] ${ck}GradUi2 on ${s}`, c.light.uiGradient2, L[s], 3.0]);
  }
  // The solid accent also carries small text in badges, steps and action buttons.
  checks.push([`[dark] on-accent on ${ck}Accent`, tok('g-on-accent'), c.accent, 4.5]);
  checks.push([`[light] on-accent on ${ck}Accent`, tok('g-on-accent', 'light'), c.light.accent, 4.5]);
  for (const theme of ['dark', 'light']) {
    const on = theme === 'light' ? c.light.onGrad : c.onGrad;
    checks.push([`[${theme}] onGrad on ${ck}Grad1`, on, c.gradient1, 4.5]);
    checks.push([`[${theme}] onGrad on ${ck}Grad2`, on, c.gradient2, 4.5]);
  }
}

let failed = 0;
for (const [name, fg, bg, min] of checks) {
  const r = ratio(fg, bg);
  const ok = r >= min;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${r.toFixed(2)}:1 (min ${min}:1)`);
}
if (failed) { console.error(`\n${failed} contrast check(s) failed.`); process.exit(1); }
console.log(`\nAll ${checks.length} contrast checks passed.`);
