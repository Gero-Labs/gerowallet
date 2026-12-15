import { readyLanguageFor, type ReadyLanguage } from '@/plugins/i18n.config';

type StoredPreferences = { config?: { locale?: string } };
export type SavedStartupState = { geroStore?: StoredPreferences; walletStore?: StoredPreferences };

/**
 * A first page can render while the worker is still loading WASM. Preview its
 * install choice only on an empty profile. The worker owns persistence, and
 * even an older store without a locale keeps its previous English default.
 */
export function startupLocaleFor(saved: SavedStartupState, uiLanguage: string | undefined): string {
  if (!saved.geroStore && !saved.walletStore) return readyLanguageFor(uiLanguage);
  return saved.geroStore?.config?.locale || saved.walletStore?.config?.locale || 'us';
}

/**
 * The UI language a fresh install should start in: the browser's language when
 * we speak it, else null (keep the 'us' default).
 *
 * Only for `onInstalled` reason 'install'. On 'update' (or a Chrome update) an
 * existing user's 'us' may be a deliberate choice, so it is never changed.
 */
export function installLocaleFor(reason: string, uiLanguage: string | null | undefined): ReadyLanguage | null {
  if (reason !== 'install') return null;
  const detected = readyLanguageFor(uiLanguage);
  return detected === 'us' ? null : detected;
}
