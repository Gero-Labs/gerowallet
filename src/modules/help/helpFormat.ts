import { helpLocale } from '@/api/helpLocale';
import { localeLanguage } from '@/plugins/i18n.config';

/** Short, locale-aware calendar date for Help content ("Oct 2, 2026"); empty when the value is not a date. */
export function formatHelpDate(value: string | null | undefined, locale: string): string {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(value));
}

/**
 * True for a language the help backend cannot answer yet: its help is asked for, and reads, in
 * English (`helpLocale`). The screens then show `help.englishFallback`, as they do for one
 * article the backend itself had no translation of.
 */
export function helpReadsInEnglish(locale: string): boolean {
  return localeLanguage(locale) !== helpLocale(locale).split('-')[0];
}
