// Every line of the Trezor vault screens exists in each language, and the two lines that name the
// minimum firmware name the version the code enforces.
import { describe, expect, it } from 'vitest';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import { ALL_TREZOR_MESSAGE_KEYS, TREZOR_VERSION_KEYS } from './messages';
import { TREZOR_VAULT_MIN_FIRMWARE_LABEL } from './trezorVaultRules';

const catalogs = { us, de, es } as unknown as Record<string, Record<string, unknown>>;

describe('the Trezor vault messages', () => {
  it.each(Object.keys(catalogs))('are all in %s', (lang) => {
    expect(ALL_TREZOR_MESSAGE_KEYS.filter(key => typeof catalogs[lang][key] !== 'string')).toEqual([]);
  });

  it.each(Object.keys(catalogs))('name the minimum firmware in %s', (lang) => {
    for (const key of TREZOR_VERSION_KEYS) expect(catalogs[lang][key]).toContain(TREZOR_VAULT_MIN_FIRMWARE_LABEL);
  });
});
