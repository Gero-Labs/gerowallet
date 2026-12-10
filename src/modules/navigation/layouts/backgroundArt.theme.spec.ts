// Light (Frost) appearance: the dashboard keeps the chain artwork and inverts it
// (hues turned back) through an `is-light` class bound to resolvedTheme. In dark
// the class is absent, so the art, its brightness filter and framing are unchanged.
// ContentLayout mounts the whole dashboard shell, so this reads its source, as the
// other ContentLayout wiring specs do.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const layout = readFileSync(resolve(__dirname, 'ContentLayout.vue'), 'utf8').replace(/\r\n/g, '\n');
const style = layout.slice(layout.indexOf('<style'));
const CLASSES = ['cardano', 'solana', 'midnight', 'bitcoin'].map((c) => `${c}-background-dashboard`);

describe('dashboard background art per theme', () => {
  it('binds is-light on the art element from resolvedTheme', () => {
    expect(layout).toMatch(
      /<div\s+:class="\[dashboardBackground\.className, \{ 'is-light': resolvedTheme === 'light' \}\]"\s+:style="\{ backgroundImage: `url\(\$\{dashboardBackground\.image\}\)` \}"\s*><\/div>/,
    );
  });

  it('inverts every chain artwork under is-light, replacing its dark filter', () => {
    const rule = style.match(/((?:\.[a-z]+-background-dashboard\.is-light,?\s*)+)\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    for (const c of CLASSES) expect(rule![1]).toContain(`.${c}.is-light`);
    expect(rule![2]).toContain('filter: invert(1) hue-rotate(180deg) saturate(0.55);');
  });

  it('keeps the light artwork a faint wash', () => {
    expect(style).toMatch(/\.cardano-background-dashboard\.is-light\[style\*='url\('\],\s*\.solana-background-dashboard\.is-light\[style\*='url\('\] \{\s*opacity: 0\.2;/);
  });

  it('keeps the dark filters as they were', () => {
    expect(style).toMatch(/\.cardano-background-dashboard \{[^}]*filter: brightness\(0\.6\);/);
    expect(style).toMatch(/\.midnight-background-dashboard \{[^}]*filter: brightness\(0\.7\);/);
    expect(style).toMatch(/\.bitcoin-background-dashboard \{[^}]*filter: brightness\(0\.7\);/);
  });
});
