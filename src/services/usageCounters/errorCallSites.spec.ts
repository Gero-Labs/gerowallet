import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from './usageCatalogue';

/**
 * Every error code but `other` is counted at a failure point somewhere in the app: pages through
 * `trackError('<code>')`, the worker through `usageWorker.error('<code>')`. Never from a script that
 * runs in a web page (the dApp-facing inject scripts and the content script).
 */

const sources = import.meta.glob<string>(
  ['/src/**/*.{ts,vue}', '!/src/**/*.spec.ts', '!/src/**/*.test.ts', '!/src/**/__fixtures__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const ERROR_CALL = /(?:trackError|usageWorker\.error)\(\s*'([a-z_]+)'/g;

function errorCalls(source: string): string[] {
  return [...source.matchAll(ERROR_CALL)].map((m) => m[1]);
}

const PAGE_SCRIPT = /^\/src\/chrome\/(inject[^/]*|content[^/]*)\.ts$/;
const COUNTER_MODULE = /^\/src\/services\/usageCounters\//;

describe('error counter call sites', () => {
  it('reads the source tree', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it('counts every error code but other outside the counter module', () => {
    const counted = new Set<string>();
    for (const [path, source] of Object.entries(sources)) {
      if (COUNTER_MODULE.test(path)) continue;
      for (const code of errorCalls(source)) counted.add(code);
    }
    expect(ERROR_CODES.filter((code) => code !== 'other' && !counted.has(code))).toEqual([]);
  });

  it('uses only catalogue codes, and never other by name', () => {
    const known = new Set<string>(ERROR_CODES.filter((code) => code !== 'other'));
    const unknown = Object.entries(sources).flatMap(([path, source]) =>
      errorCalls(source).filter((code) => !known.has(code)).map((code) => `${path}: ${code}`));
    expect(unknown).toEqual([]);
  });

  it('never passes anything but a literal code', () => {
    const offenders = Object.entries(sources)
      .filter(([path]) => !COUNTER_MODULE.test(path))
      .flatMap(([path, source]) => [...source.matchAll(/(?:trackError|usageWorker\.error)\(\s*([^'\s)])/g)]
        .map((m) => `${path}: ${m[1]}`));
    expect(offenders).toEqual([]);
  });

  it('never counts from the inject or content scripts', () => {
    const pageScripts = Object.keys(sources).filter((path) => PAGE_SCRIPT.test(path));
    expect(pageScripts).toContain('/src/chrome/inject.ts');
    const offenders = pageScripts.filter((path) => /trackError|usageWorker|usageCounters/.test(sources[path]));
    expect(offenders).toEqual([]);
  });
});
