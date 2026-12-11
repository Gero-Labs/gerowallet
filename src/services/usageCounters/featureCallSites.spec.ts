import { describe, expect, it } from 'vitest';
import { FEATURE_KEYS } from './usageCatalogue';

/**
 * Every feature key is counted somewhere in the app, and never from a script that runs in a web page
 * (the dApp-facing inject scripts and the content script): those could only ever count with the page's origin.
 */

const sources = import.meta.glob<string>(
  ['/src/**/*.{ts,vue}', '!/src/**/*.spec.ts', '!/src/**/*.test.ts', '!/src/**/__fixtures__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const FEATURE_CALL = /trackUsage\(\s*\{\s*type:\s*'feature_(?:open|done)',\s*subject:\s*'([a-z_]+)'/g;

function featureCalls(source: string): string[] {
  return [...source.matchAll(FEATURE_CALL)].map((m) => m[1]);
}

const PAGE_SCRIPT = /^\/src\/chrome\/(inject[^/]*|content[^/]*)\.ts$/;
const COUNTER_MODULE = /^\/src\/services\/usageCounters\//;

describe('feature counter call sites', () => {
  it('reads the source tree', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it('counts every feature key outside the counter module', () => {
    const counted = new Set<string>();
    for (const [path, source] of Object.entries(sources)) {
      if (COUNTER_MODULE.test(path)) continue;
      for (const key of featureCalls(source)) counted.add(key);
    }
    expect(FEATURE_KEYS.filter((key) => !counted.has(key))).toEqual([]);
  });

  it('uses only catalogue keys', () => {
    const known = new Set<string>(FEATURE_KEYS);
    const unknown = Object.entries(sources).flatMap(([path, source]) =>
      featureCalls(source).filter((key) => !known.has(key)).map((key) => `${path}: ${key}`));
    expect(unknown).toEqual([]);
  });

  it('counts an open per opening, never once per page lifetime', () => {
    // A once-per-page open would let a dashboard tab open all day count one open against many dones.
    const oncePerPage = Object.entries(sources).filter(([, source]) =>
      /\w+Once\(\s*\{\s*type:\s*'feature_open'/.test(source)).map(([path]) => path);
    expect(oncePerPage).toEqual([]);
  });

  it('never counts from the inject or content scripts', () => {
    const pageScripts = Object.keys(sources).filter((path) => PAGE_SCRIPT.test(path));
    expect(pageScripts).toContain('/src/chrome/inject.ts');
    expect(pageScripts).toContain('/src/chrome/content.ts');
    const offenders = pageScripts.filter((path) => /trackUsage|usageCounters/.test(sources[path]));
    expect(offenders).toEqual([]);
  });
});
