import i18n from '@/plugins/i18n';
import { isBetaLanguage } from '@/plugins/i18n.config';

/**
 * A language's name as a picker shows it: its own name, and "(Beta)" after it while its
 * translation is in beta (`BETA_LANGUAGES`). Called from templates, so it follows the locale.
 */
export function languageLabel(language: { name: string; iso: string }): string {
  if (!isBetaLanguage(language.iso)) return language.name;
  return i18n.t('common.labelParens', { label: language.name, value: i18n.t('settings.ownership.beta') });
}
