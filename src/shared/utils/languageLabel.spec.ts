import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/plugins/i18n', () => ({
  default: {
    t: (key: string, params?: Record<string, unknown>) =>
      (params ? `${key}[${params['label'] ?? ''}|${params['value'] ?? ''}]` : key),
  },
}));

import languages from '@/plugins/languages';
import { BETA_LANGUAGES, READY_LANGUAGES, isBetaLanguage } from '@/plugins/i18n.config';
import { languageLabel } from './languageLabel';

describe('languageLabel', () => {
  it('marks Japanese as beta and leaves the other ready languages as their own name', () => {
    expect(languageLabel(languages.jp)).toBe('common.labelParens[日本語|settings.ownership.beta]');
    for (const key of ['us', 'de', 'es'] as const) expect(languageLabel(languages[key])).toBe(languages[key].name);
  });

  it('only a ready language can be in beta', () => {
    expect(BETA_LANGUAGES).toEqual(['jp']);
    for (const beta of BETA_LANGUAGES) expect(READY_LANGUAGES).toContain(beta);
    expect(isBetaLanguage('jp')).toBe(true);
    expect(isBetaLanguage('us')).toBe(false);
    expect(isBetaLanguage(null)).toBe(false);
  });

  it('every language picker shows the label, never the bare name', () => {
    const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');
    const selector = read('modules/navigation/components/LanguageSelector.vue');
    expect(selector.match(/languageLabel\(item\)/g)).toHaveLength(1);
    expect(selector).not.toContain('{{ item.name }}');
    // The profile tab's language select: its menu rows and the chosen value, both beside a flag.
    const profile = read('modules/dashboard/components/ProfileTab.vue');
    expect(profile.match(/<flag :iso="item\.iso"[^>]*><\/flag>\s*<\/v-avatar>\s*(<div class="g-list-content">\s*<v-list-item-title>|<span>)\{\{ languageLabel\(item\) \}\}/g)).toHaveLength(2);
  });
});
