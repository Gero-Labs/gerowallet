import { describe, expect, it } from 'vitest';
import { installLocaleFor, startupLocaleFor } from './installLocale';

describe('startupLocaleFor', () => {
  it('renders the install language even before the worker writes its first snapshot', () => {
    expect(startupLocaleFor({}, 'ja-JP')).toBe('jp');
    expect(startupLocaleFor({}, 'ko')).toBe('us');
  });

  it('respects saved preferences and keeps the old default on existing profiles', () => {
    const walletStore = { config: { locale: 'es' } };
    expect(startupLocaleFor({ walletStore, geroStore: { config: { locale: 'us' } } }, 'ja')).toBe('us');
    expect(startupLocaleFor({ walletStore }, 'ja')).toBe('es');
    expect(startupLocaleFor({ geroStore: {} }, 'ja')).toBe('us');
  });
});

describe('installLocaleFor', () => {
  it('starts a fresh install in the browser language when it is ready', () => {
    expect(installLocaleFor('install', 'es-419')).toBe('es');
    expect(installLocaleFor('install', 'de-AT')).toBe('de');
    expect(installLocaleFor('install', 'ja')).toBe('jp');
    expect(installLocaleFor('install', 'ja-JP')).toBe('jp');
  });

  it('keeps the default for English and for languages we do not speak yet', () => {
    expect(installLocaleFor('install', 'en-US')).toBeNull();
    expect(installLocaleFor('install', 'ko')).toBeNull();
    expect(installLocaleFor('install', undefined)).toBeNull();
  });

  it('never changes an existing user on update', () => {
    expect(installLocaleFor('update', 'es-419')).toBeNull();
    expect(installLocaleFor('chrome_update', 'es-419')).toBeNull();
    expect(installLocaleFor('shared_module_update', 'de')).toBeNull();
    expect(installLocaleFor('update', 'ja')).toBeNull();
  });
});
