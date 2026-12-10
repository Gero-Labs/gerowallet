// Light (Frost) appearance: the side panel keeps the chain artwork and inverts it
// (hues turned back) through an `is-light` class bound to resolvedTheme, as the
// dashboard does. In dark the class is absent, so the art and its filters are unchanged.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const layout = readFileSync(resolve(__dirname, 'MiniLayout.vue'), 'utf8').replace(/\r\n/g, '\n');
const style = layout.slice(layout.indexOf('<style'));

describe('side panel background art per theme', () => {
  it('binds is-light on the art element from resolvedTheme', () => {
    expect(layout).toContain("'is-light': resolvedTheme === 'light'");
    expect(layout).toContain("import { resolvedTheme } from '@/shared/appearance/useAppearance';");
  });

  it('inverts the artwork under is-light, above the chain-specific filters', () => {
    expect(style).toMatch(/\.mini-bg\.is-light \{\s*filter: invert\(1\) hue-rotate\(180deg\);\s*\}/);
  });

  it('keeps the dark filters as they were', () => {
    expect(style).toMatch(/\.mini-bg \{[^}]*filter: brightness\(0\.45\);/);
    expect(style).toMatch(/\.mini-bg--midnight \{[^}]*filter: brightness\(0\.6\);/);
  });
});
