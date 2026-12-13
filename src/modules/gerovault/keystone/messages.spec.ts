// Every line of the Keystone vault screens exists in each language, and every refusal code has one.
import { describe, expect, it } from 'vitest';
import us from '@/plugins/i18n/us';
import de from '@/plugins/i18n/de';
import es from '@/plugins/i18n/es';
import { ALL_KEYSTONE_MESSAGE_KEYS, KEYSTONE_VAULT_ERROR_KEYS } from './messages';
import { KEYSTONE_VAULT_ERROR_CODES } from './keystoneVaultRules';
import { UNLOCK_PROBLEM_KEYS } from '@/modules/gerovault/create/messages';
import { INVITE_PROBLEM_KEYS } from '@/modules/gerovault/invites/messages';

const catalogs = { us, de, es } as unknown as Record<string, Record<string, unknown>>;

describe('the Keystone vault messages', () => {
  it.each(Object.keys(catalogs))('are all in %s', (lang) => {
    expect(ALL_KEYSTONE_MESSAGE_KEYS.filter(key => typeof catalogs[lang][key] !== 'string')).toEqual([]);
    expect(typeof catalogs[lang]['gerovault.drepKeys.keystoneLater']).toBe('string');
  });

  it('give every refusal code a line, on the create and invitation screens too', () => {
    expect(Object.keys(KEYSTONE_VAULT_ERROR_KEYS).sort()).toEqual([...KEYSTONE_VAULT_ERROR_CODES].sort());
    for (const map of [UNLOCK_PROBLEM_KEYS, INVITE_PROBLEM_KEYS] as Readonly<Record<string, string>>[]) {
      for (const code of KEYSTONE_VAULT_ERROR_CODES) expect(map[code]).toBe(KEYSTONE_VAULT_ERROR_KEYS[code]);
    }
  });
});
