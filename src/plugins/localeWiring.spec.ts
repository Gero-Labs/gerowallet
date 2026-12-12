import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import TimeAgo from 'javascript-time-ago';
import { helpLocale } from '@/api/helpLocale';
import { formatHelpDate, helpReadsInEnglish } from '@/modules/help/helpFormat';
import { swapWidgetLocale } from '@/modules/swap/swapWidgetLocale';
import { LOCALES as ANNOUNCEMENT_LOCALES } from '@/services/announcements/announcementRules';
import { toBcp47 } from '@/services/notify/notifyRegistration';
import { getLocaleCode, loadLanguage } from './i18n';
import { LOCALE_TAGS, READY_LANGUAGES, localeLanguage, localeTag, readyLanguageFor } from './i18n.config';
import { PUSH_LOCALES } from './i18n/push';
import languages from './languages';
import './time';
import vuetify from './vuetify';

/**
 * A language is more than its catalog. Most of what it needs fails WITHOUT a
 * warning when it is missing: relative times, Vuetify's own text and the help
 * centre read in English, a push registers under a tag the server does not know,
 * and an announcement that carries the language is dropped whole. This spec turns
 * each of those into a failure that names the file.
 *
 * Deliberately NOT inside `src/plugins/i18n/`: `loadLanguage()` glob-imports every
 * module there as a candidate locale (see i18n.config.ts).
 */
const source = (path: string): string => readFileSync(join(__dirname, '../..', path), 'utf8');
const wired = Object.keys(LOCALE_TAGS);

describe('the locale table', () => {
  it('names a real regional tag and its language for every key', () => {
    for (const key of wired) {
      const { tag, language } = LOCALE_TAGS[key]!;
      expect(Intl.getCanonicalLocales(tag), key).toEqual([tag]);
      expect(tag.split('-')[0], key).toBe(language);
      expect(localeTag(key)).toBe(tag);
      expect(localeLanguage(key)).toBe(language);
      expect(getLocaleCode(key)).toBe(tag);
    }
  });

  it('gives each language to one key, so a browser language picks one locale', () => {
    const spoken = wired.map((key) => LOCALE_TAGS[key]!.language);
    expect(new Set(spoken).size).toBe(spoken.length);
  });

  it('reads an unknown key as English, and never as a property of Object', () => {
    for (const key of ['', 'fr', 'ja', 'constructor', 'toString', '__proto__']) {
      expect(localeTag(key), key).toBe('en-US');
      expect(localeLanguage(key), key).toBe('en');
    }
    expect(localeTag(undefined)).toBe('en-US');
    expect(localeLanguage(null)).toBe('en');
  });

  it('offers a browser language only once its locale is ready', () => {
    for (const key of wired) {
      const ready = (READY_LANGUAGES as readonly string[]).includes(key);
      expect(readyLanguageFor(LOCALE_TAGS[key]!.tag), key).toBe(ready ? key : 'us');
    }
  });

  it('has Japanese under the key jp, and offers it to a Japanese browser', () => {
    expect(LOCALE_TAGS['jp']).toEqual({ tag: 'ja-JP', language: 'ja' });
    expect(READY_LANGUAGES).toContain('jp');
    expect(readyLanguageFor('ja')).toBe('jp');
    expect(readyLanguageFor('ja-JP')).toBe('jp');
  });
});

describe('every wired language, ready or not', () => {
  for (const key of wired) {
    const { tag, language } = LOCALE_TAGS[key]!;

    it(`${key}: Vuetify has its own text in ${language} (vuetify.ts)`, () => {
      expect(Object.keys(vuetify.locale.messages.value)).toContain(language);
    });

    it(`${key}: relative times are in ${language} (time.ts)`, () => {
      const fiveMinutesAgo = Date.now() - 5 * 60_000;
      const english = new TimeAgo('en-US').format(fiveMinutesAgo);
      const text = new TimeAgo(tag).format(fiveMinutesAgo);
      expect(text).toContain('5');
      // A language that was never added falls back to the default one, English.
      if (language === 'en') expect(text).toBe(english);
      else expect(text).not.toBe(english);
    });

    it(`${key}: an announcement may carry ${language} (announcementRules.ts)`, () => {
      expect(ANNOUNCEMENT_LOCALES).toContain(language);
    });

    it(`${key}: push registration sends the language, not our key (notifyRegistration.ts)`, () => {
      expect(toBcp47(key)).toBe(language);
    });

    it(`${key}: the language pickers can show it (languages.ts)`, () => {
      // ProfileTab filters and selects by `iso`, LanguageSelector by key: they must be the same word.
      expect((languages as Record<string, { iso: string }>)[key]?.iso).toBe(key);
    });
  }
});

describe('dates and numbers', () => {
  // `Intl` takes a key it does not know ('us', 'jp') without complaint and formats for the
  // BROWSER's language instead: an English wallet in a German browser showed German dates.
  const RAW_KEY = /(?:Intl\.\w+\(|\.toLocale(?:Date|Time)?String\()\s*(?:String\()?\$?i18n\.(?:global\.)?locale\b/;
  const sources = (readdirSync(join(__dirname, '..'), { recursive: true }) as string[])
    .filter((file) => /\.(ts|vue)$/.test(file) && !/\.spec\.ts$/.test(file));

  it('are never formatted with our locale key as it is: use getLocaleCode()', () => {
    expect(sources.length).toBeGreaterThan(1000);
    const offenders = sources.filter((file) => RAW_KEY.test(source(join('src', file))));
    expect(offenders).toEqual([]);
  });

  it('would catch each form it is written for', () => {
    for (const line of [
      "date.toLocaleDateString(i18n.locale, { dateStyle: 'medium' })",
      'at.toLocaleString( i18n.locale )',
      'new Intl.NumberFormat(String(i18n.locale))',
      'new Intl.DateTimeFormat($i18n.locale)',
      'd.toLocaleTimeString(i18n.global.locale.value)',
    ]) expect(RAW_KEY.test(line), line).toBe(true);
    for (const line of [
      'date.toLocaleDateString(getLocaleCode(i18n.locale))',
      "value.toLocaleString('en-US')",
      'new Intl.DateTimeFormat(uiLocale())',
    ]) expect(RAW_KEY.test(line), line).toBe(false);
  });

  it('get a tag the browser knows for every wired key, which our keys are not', () => {
    const date = new Date(Date.UTC(2026, 11, 5));
    const medium = (locale: string) => date.toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' });
    expect(medium(getLocaleCode('jp'))).toBe('2026/12/05');
    expect(medium(getLocaleCode('de'))).toBe('05.12.2026');
    expect(medium(getLocaleCode('us'))).toBe('Dec 5, 2026');
    // The key itself is no language: it formats for whatever the runtime's own language is.
    expect(medium('jp')).toBe(medium(new Intl.DateTimeFormat().resolvedOptions().locale));
  });
});

describe('the Japanese font stack (baseline.css)', () => {
  const families = (css: string, block: RegExp): string[] => {
    const value = /--g-font-ui:\s*([^;]+);/.exec(block.exec(css)?.[0] ?? '')?.[1] ?? '';
    return value.split(',').map((family) => family.trim()).filter(Boolean);
  };
  const base = families(source('src/shared/styles/tokens.css'), /:root\s*\{[\s\S]*?\n\}/);
  const japanese = families(source('src/shared/styles/baseline.css'), /html:lang\(ja\)\s*\{[\s\S]*?\n\}/);
  // The wallet's own face is quoted; what follows it is the system's.
  const brand = base.slice(0, base.findIndex((family) => !family.startsWith("'")));

  it('is the wallet stack with the Japanese fonts in between: change both together', () => {
    expect(brand.length).toBeGreaterThan(0);
    expect(japanese.length).toBeGreaterThan(base.length);
    expect(japanese.slice(0, brand.length)).toEqual(brand);
    expect(japanese.slice(brand.length - base.length)).toEqual(base.slice(brand.length));
  });

  it('applies to the tag the page is given', () => {
    // `:lang(ja)` matches by prefix: the page language is the full regional tag.
    expect(localeTag('jp').split('-')[0]).toBe('ja');
  });
});

describe('every ready language', () => {
  it('is in the locale table', () => {
    for (const key of READY_LANGUAGES) expect(wired, key).toContain(key);
  });

  // Languages the help backend has no content in yet. It answers a locale name it does not
  // know with 400 (`/api/help/home?locale=ja-JP`, checked 2026-12-06), so such a language must
  // go on asking for English, and the reader says the article is in English. Take a key off
  // this list in the change that gives `helpLocale` its name for it.
  const HELP_STILL_IN_ENGLISH: readonly string[] = ['jp'];

  for (const key of READY_LANGUAGES) {
    // The backend's own names (its Spanish is 'es-ES'), so only the language is compared.
    it(`${key}: the help centre asks the backend for it, or says it reads in English (api/helpLocale.ts)`, () => {
      if (HELP_STILL_IN_ENGLISH.includes(key)) {
        expect(helpLocale(key)).toBe('en-US');
        expect(helpReadsInEnglish(key)).toBe(true);
      } else {
        expect(helpLocale(key).split('-')[0]).toBe(localeLanguage(key));
        expect(helpReadsInEnglish(key)).toBe(false);
      }
    });
  }

  // Languages the vendored swap widget does not carry yet (src/vendor/gero-swap: English, German,
  // Spanish). The Swap page reads in English for them. Take a key off this list in the change that
  // vendors a widget build with that language and names it in `swapWidgetLocale`.
  const SWAP_STILL_IN_ENGLISH: readonly string[] = ['jp'];

  for (const key of READY_LANGUAGES) {
    it(`${key}: the swap widget is given it, or English on purpose (swap/swapWidgetLocale.ts)`, () => {
      expect(swapWidgetLocale(key)).toBe(SWAP_STILL_IN_ENGLISH.includes(key) ? 'us' : key);
    });
  }

  it('formats help dates in the wallet\'s language, whatever the backend is asked for', () => {
    expect(formatHelpDate('2026-12-05T00:00:00Z', localeTag('jp'))).toBe('2026年12月5日');
    expect(formatHelpDate('2026-12-05T00:00:00Z', localeTag('us'))).toBe('Dec 5, 2026');
  });

  for (const key of READY_LANGUAGES.filter((l) => l !== 'us')) {
    it(`${key}: is compiled (scripts/i18n-compiler.mjs)`, () => {
      const list = /const locales = \[([^\]]*)\]/.exec(source('scripts/i18n-compiler.mjs'))?.[1] ?? '';
      expect(list.split(',').map((l) => l.trim().replace(/['"]/g, ''))).toContain(key);
    });

    it(`${key}: loads in a page (the loaders in i18n.ts)`, async () => {
      await expect(loadLanguage(key)).resolves.toBeUndefined();
    });

    it(`${key}: is registered in the worker (backgroundLocales.ts)`, () => {
      const worker = source('src/chrome/backgroundLocales.ts');
      expect(worker).toContain(`'virtual:gero-locales/${key}'`);
      expect(worker).toContain(`registerLocaleMessages('${key}'`);
    });

    it(`${key}: has its push strings (push.ts)`, () => {
      expect(PUSH_LOCALES as readonly string[]).toContain(key);
    });
  }
});
