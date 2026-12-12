/**
 * i18n Configuration
 * Centralized constants for internationalization
 *
 * Deliberately NOT inside `src/plugins/i18n/`. `loadLanguage()` there resolves a
 * template-literal import of `@/plugins/i18n/<lang>.ts`, which Vite expands into
 * a map of EVERY module in that directory - so a config module living beside the
 * locales became a candidate locale, and its inlined namespace ended up read (in
 * the single-iife background bundle) ~161k lines before it is declared. Keeping
 * it one level up leaves the glob to actual languages. See
 * scripts/check-bundle-tdz.mjs.
 */

/**
 * Languages that are ready for production use
 * Only these languages will be shown in the language selector
 */
export const READY_LANGUAGES = ['us', 'de', 'es'] as const;

export type ReadyLanguage = typeof READY_LANGUAGES[number];

/**
 * What everything outside this app calls each of our locale keys. Our keys are
 * flag codes ('us' is English, 'jp' is Japanese), so a browser API, a library
 * or a server never takes one as it is:
 *  - `tag`: the regional BCP 47 tag for `Intl`, dates and `<html lang>`;
 *  - `language`: the language subtag Vuetify, relative times, push registration
 *    and announcement content are keyed by.
 *
 * A language is listed here BEFORE it is ready: its row does nothing until its
 * key is in READY_LANGUAGES, and then nothing that reads this table falls back
 * to English without a warning. Japanese ('jp') is wired and not ready: it has
 * no catalog yet. `localeWiring.spec.ts` names what a ready language still needs.
 */
export const LOCALE_TAGS: Readonly<Record<string, { tag: string; language: string }>> = {
  us: { tag: 'en-US', language: 'en' },
  de: { tag: 'de-DE', language: 'de' },
  es: { tag: 'es-419', language: 'es' },
  jp: { tag: 'ja-JP', language: 'ja' },
};

// Own keys only: a key like 'constructor' must not resolve to Object.prototype.
const tagsOf = (locale: string | null | undefined) =>
  (locale && Object.prototype.hasOwnProperty.call(LOCALE_TAGS, locale) ? LOCALE_TAGS[locale] : undefined);

/** The regional BCP 47 tag of one of our locale keys ('us' -> 'en-US'); English for a key we do not know. */
export function localeTag(locale: string | null | undefined): string {
  return tagsOf(locale)?.tag ?? 'en-US';
}

/** The language subtag of one of our locale keys ('us' -> 'en', 'jp' -> 'ja'); English for a key we do not know. */
export function localeLanguage(locale: string | null | undefined): string {
  return tagsOf(locale)?.language ?? 'en';
}

/**
 * The ready UI language that serves a browser language tag, e.g.
 * `chrome.i18n.getUILanguage()` values like 'es-419', 'de-AT' or 'en-GB'.
 * Anything we do not speak yet falls back to 'us'.
 */
export function readyLanguageFor(tag: string | null | undefined): ReadyLanguage {
  const primary = (tag || '').toLowerCase().split(/[-_]/)[0];
  return READY_LANGUAGES.find((locale) => LOCALE_TAGS[locale]?.language === primary) ?? 'us';
}
