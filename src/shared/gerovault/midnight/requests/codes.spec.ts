// Every refusal code and warning the review can give has copy in each language, under the keys
// `contracts.ts` names, so a sheet never shows a raw code.
import { describe, expect, it } from 'vitest';
import us from '@/plugins/i18n/gerovaultMidnight/approve.us';
import de from '@/plugins/i18n/gerovaultMidnight/approve.de';
import es from '@/plugins/i18n/gerovaultMidnight/approve.es';
import { MIDNIGHT_REFUSAL_CODES, MIDNIGHT_REVIEW_WARNINGS, refusalCopyKey, warningCopyKey } from './codes';

const LOCALES = { us, de, es } as Record<string, Record<string, string>>;

describe('refusal and warning copy', () => {
  it('lists each code once', () => {
    expect(new Set(MIDNIGHT_REFUSAL_CODES).size).toBe(MIDNIGHT_REFUSAL_CODES.length);
    expect(new Set(MIDNIGHT_REVIEW_WARNINGS).size).toBe(MIDNIGHT_REVIEW_WARNINGS.length);
    expect(MIDNIGHT_REFUSAL_CODES).toHaveLength(45);
    expect(MIDNIGHT_REVIEW_WARNINGS).toHaveLength(4);
  });

  it('names the keys contracts.ts gives', () => {
    expect(refusalCopyKey('EXPIRED')).toBe('gerovaultMidnight.approve.refusal.EXPIRED');
    expect(warningCopyKey('TEST_DELAYS')).toBe('gerovaultMidnight.approve.warning.TEST_DELAYS');
  });

  it.each(Object.keys(LOCALES))('has copy for every code in %s', lang => {
    const locale = LOCALES[lang];
    for (const code of MIDNIGHT_REFUSAL_CODES) expect(locale[refusalCopyKey(code)], code).toMatch(/\S/);
    for (const code of MIDNIGHT_REVIEW_WARNINGS) expect(locale[warningCopyKey(code)], code).toMatch(/\S/);
  });
});
