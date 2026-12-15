// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { READY_LANGUAGES } from './i18n.config';
import i18n, { loadLanguage, updateI18nLocale } from './i18n';

beforeEach(() => { i18n.locale = 'us'; });
describe('precompiled production locale runtime', () => {
  // Exercise the page loader before the worker eagerly registers every catalog.
  it('loads Japanese on demand and renders translated wallet copy', async () => {
    expect(await updateI18nLocale('jp')).toBe(true);
    expect(i18n.t('publicMessage.label')).toBe('公開メッセージ');
    expect(i18n.t('tax.export.nexusHint', { count: 27 })).toContain('27列');
  });
  it('renders explicit-locale worker messages without a DOM', async () => {
    expect(typeof document).toBe('undefined');
    await import('@/chrome/backgroundLocales');
    for (const locale of READY_LANGUAGES) {
      const message = i18n.t('common.extensionUpdatedMessage', locale, { version: '9.9.9' });
      expect(message).toContain('9.9.9');
      expect(message).not.toBe('common.extensionUpdatedMessage');
    }
    expect(i18n.t('common.walletBrand', 'jp')).toBe('ジェロ');
    expect(i18n.locale).toBe('us');
  });
  it.each(READY_LANGUAGES)('preserves literal email, Lightning and plural interpolation in %s', async (locale) => {
    await loadLanguage(locale);
    i18n.locale = locale;
    expect(i18n.t('help.notice.noWallets')).toContain('support@gerowallet.io');
    expect(i18n.t('lightning.inputPlaceholder')).toContain('user@domain.com');
    expect(i18n.t('lightning.lightningExplainer')).toContain('user@domain.com');
    expect(i18n.tc('miniGero.pendingRequestCount', 2, { count: 2 })).toContain('2');
  });
  it('does not silently load an unsupported catalog or reverse a newer language choice', async () => {
    await expect(loadLanguage('xx')).rejects.toThrow('Unsupported locale');
    await Promise.all([updateI18nLocale('de'), updateI18nLocale('es')]);
    expect(i18n.locale).toBe('es');
  });
});
