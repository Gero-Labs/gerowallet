import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LOCALE, STORE_LISTING, localeMessages, writeLocales } from './store-listing.mjs';

describe('store listing strings', () => {
  const locales = Object.keys(STORE_LISTING);

  it('has the default locale and the app languages', () => {
    expect(locales).toContain(DEFAULT_LOCALE);
    expect(locales.sort()).toEqual(['de', 'en', 'es', 'ja']);
  });

  it('keeps every language on the same keys', () => {
    const keys = Object.keys(STORE_LISTING[DEFAULT_LOCALE]).sort();
    for (const locale of locales) expect(Object.keys(STORE_LISTING[locale]).sort()).toEqual(keys);
  });

  it.each(locales)('%s fits Chrome limits (name 75, description 132)', (locale) => {
    const { extName, extNameBeta, extDescription } = STORE_LISTING[locale];
    expect(extName.length).toBeLessThanOrEqual(75);
    expect(extNameBeta.length).toBeLessThanOrEqual(75);
    expect(extDescription.length).toBeLessThanOrEqual(132);
    expect(extDescription).not.toMatch(/—/);
  });

  it('writes messages.json in Chrome format', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'locales-'));
    await writeLocales(dir);
    const written = JSON.parse(readFileSync(join(dir, '_locales', 'es', 'messages.json'), 'utf8'));
    expect(written).toEqual(localeMessages('es'));
    expect(written.extName).toEqual({ message: STORE_LISTING.es.extName });
  });

  it('refuses an unknown language', () => {
    expect(() => localeMessages('fr')).toThrow();
  });
});
