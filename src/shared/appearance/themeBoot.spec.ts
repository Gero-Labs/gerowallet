// The blocking head script (src/boot/theme-boot.js) sets <html data-theme> before
// the first frame. It cannot import appearance.ts (a classic, same-origin file), so
// this spec holds it to the same answer as resolveAppearance(parseAppearance(x)),
// for every stored value, corrupt ones included, and checks every UI HTML entry
// loads it in <head> before any stylesheet or script.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPEARANCE_MIRROR_KEY, parseAppearance, resolveAppearance } from './appearance';

const ROOT = resolve(__dirname, '../../..');
const SCRIPT_PATH = resolve(ROOT, 'src/boot/theme-boot.js');
const SCRIPT_TAG = '<script src="/boot/theme-boot.js"></script>';

interface Run {
  theme: string | undefined;
  attributes: Record<string, string>;
}

function run(opts: { stored?: unknown; prefersLight?: boolean; storageThrows?: 'getItem' | 'access'; noMatchMedia?: boolean }): Run {
  const attributes: Record<string, string> = {};
  const documentElement = {
    dataset: {} as Record<string, string>,
    setAttribute(name: string, value: string) {
      attributes[name] = String(value);
      if (name === 'data-theme') this.dataset['theme'] = String(value);
    },
  };
  const storage = {
    getItem(key: string) {
      if (opts.storageThrows === 'getItem') throw new Error('SecurityError');
      return key === APPEARANCE_MIRROR_KEY && opts.stored !== undefined ? (opts.stored as string) : null;
    },
  };
  const window: Record<string, unknown> = {};
  Object.defineProperty(window, 'localStorage', {
    get() {
      if (opts.storageThrows === 'access') throw new Error('SecurityError');
      return storage;
    },
  });
  if (!opts.noMatchMedia) {
    window['matchMedia'] = (query: string) => ({ matches: query === '(prefers-color-scheme: light)' && !!opts.prefersLight });
  }
  const code = readFileSync(SCRIPT_PATH, 'utf8');
  new Function('window', 'document', 'localStorage', 'matchMedia', code)(window, { documentElement }, undefined, undefined);
  return { theme: documentElement.dataset['theme'], attributes };
}

const STORED: unknown[] = [
  'dark', 'light', 'system', undefined, null, '', 'Light', 'LIGHT', ' light', 'light ', 'system ',
  'auto', 'true', '1', '{"mode":"light"}', '"light"', 'dark;light', 'light\u0000', '<img src=x>',
];

describe('theme-boot.js', () => {
  for (const prefersLight of [false, true]) {
    it.each(STORED.map((s) => [JSON.stringify(s) ?? 'undefined', s]))(
      `stored %s with prefersLight=${prefersLight} matches resolveAppearance`,
      (_label, stored) => {
        const expected = resolveAppearance(parseAppearance(stored ?? null), prefersLight);
        expect(run({ stored, prefersLight }).theme).toBe(expected);
      },
    );
  }

  it('falls back to dark when getItem throws', () => {
    expect(run({ storageThrows: 'getItem', stored: 'light' }).theme).toBe('dark');
  });

  it('falls back to dark when localStorage itself throws', () => {
    expect(run({ storageThrows: 'access', stored: 'light' }).theme).toBe('dark');
  });

  it('treats system as dark without matchMedia', () => {
    expect(run({ stored: 'system', noMatchMedia: true }).theme).toBe('dark');
  });

  it('only ever writes data-theme, and only dark or light', () => {
    for (const stored of STORED) {
      for (const prefersLight of [false, true]) {
        const { attributes } = run({ stored, prefersLight });
        expect(Object.keys(attributes)).toEqual(['data-theme']);
        expect(['dark', 'light']).toContain(attributes['data-theme']);
      }
    }
  });

  it('uses no eval, innerHTML or network', () => {
    const code = readFileSync(SCRIPT_PATH, 'utf8');
    expect(code).not.toMatch(/\beval\b|innerHTML|outerHTML|insertAdjacentHTML|document\.write|fetch\(|XMLHttpRequest|import\(|importScripts|new Function|\.src\s*=|createElement/);
  });
});

function htmlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return htmlFiles(path);
    return name.endsWith('.html') ? [path] : [];
  });
}

// Every page that renders the wallet UI. The offscreen prover page has no UI.
const UI_ENTRIES = htmlFiles(resolve(ROOT, 'src'))
  .map((p) => relative(ROOT, p).split(sep).join('/'))
  .filter((p) => !p.startsWith('src/offscreen/'));

describe('UI HTML entries load theme-boot.js first', () => {
  it('finds the options and side panel entries', () => {
    expect(UI_ENTRIES).toEqual(expect.arrayContaining(['src/options/index.html', 'src/sidepanel/index.html']));
  });

  it.each(UI_ENTRIES)('%s has the script in <head> before any stylesheet or script', (file) => {
    const html = readFileSync(resolve(ROOT, file), 'utf8');
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
    const at = head.indexOf(SCRIPT_TAG);
    expect(at).toBeGreaterThan(-1);
    // Everything else in <head> that loads styles or code comes after the tag: nothing
    // before it, and the first other loader (there is one, so the check is not vacuous)
    // sits at or past the tag's position once the tag is taken out.
    const loader = /<link[^>]*rel=["']stylesheet|<script\b|<style\b/i;
    expect(head.slice(0, at)).not.toMatch(loader);
    const firstOther = head.replace(SCRIPT_TAG, '').search(loader);
    expect(firstOther).toBeGreaterThanOrEqual(at);
  });
});
