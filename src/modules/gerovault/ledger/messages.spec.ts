// Every line of the Ledger vault screens exists in each language, and the two lines that name the
// minimum Cardano app name the version the code enforces.
import { describe, expect, it } from 'vitest';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import { ALL_LEDGER_MESSAGE_KEYS, LEDGER_VERSION_KEYS } from './messages';
import { LEDGER_VAULT_MIN_APP_LABEL } from './ledgerVaultRules';

const catalogs = { us, de, es } as unknown as Record<string, Record<string, unknown>>;

describe('the Ledger vault messages', () => {
  it.each(Object.keys(catalogs))('are all in %s', (lang) => {
    expect(ALL_LEDGER_MESSAGE_KEYS.filter(key => typeof catalogs[lang][key] !== 'string')).toEqual([]);
  });

  it.each(Object.keys(catalogs))('name the minimum app version in %s', (lang) => {
    for (const key of LEDGER_VERSION_KEYS) expect(catalogs[lang][key]).toContain(LEDGER_VAULT_MIN_APP_LABEL);
  });
});
