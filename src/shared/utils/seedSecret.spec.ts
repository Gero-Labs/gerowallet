import { describe, expect, it } from 'vitest';
import * as bip39 from 'bip39';
import {
  InvalidSeedSecretError,
  MAX_BIP39_PASSPHRASE_LENGTH,
  openSeedText,
  sealableSeedText,
  seedTextHasPassphrase,
} from './seedSecret';

const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

describe('seedSecret', () => {
  it('seals a phrase with no passphrase as the phrase itself, so existing records read unchanged', () => {
    expect(sealableSeedText(PHRASE)).toBe(PHRASE);
    expect(sealableSeedText(PHRASE, '')).toBe(PHRASE);
    expect(openSeedText(PHRASE)).toEqual({ mnemonic: PHRASE, passphrase: '' });
    expect(seedTextHasPassphrase(PHRASE)).toBe(false);
  });

  it('round-trips a passphrase exactly as typed, spaces, quotes and non-ASCII included', () => {
    for (const passphrase of ['TREZOR', ' leading and trailing ', 'quote " and \\ backslash', 'パスフレーズ', 'a\nb']) {
      const sealed = sealableSeedText(PHRASE, passphrase);
      expect(seedTextHasPassphrase(sealed)).toBe(true);
      expect(openSeedText(sealed)).toEqual({ mnemonic: PHRASE, passphrase });
    }
  });

  it('never reads as a valid BIP-39 phrase, so a reader that does not know it fails closed', () => {
    expect(bip39.validateMnemonic(sealableSeedText(PHRASE, 'TREZOR'))).toBe(false);
  });

  it('refuses a passphrase over the length bound', () => {
    expect(() => sealableSeedText(PHRASE, 'x'.repeat(MAX_BIP39_PASSPHRASE_LENGTH + 1))).toThrow(InvalidSeedSecretError);
    expect(openSeedText(sealableSeedText(PHRASE, 'x'.repeat(MAX_BIP39_PASSPHRASE_LENGTH))).passphrase).toHaveLength(MAX_BIP39_PASSPHRASE_LENGTH);
  });

  it('refuses a malformed sealed text instead of guessing', () => {
    for (const text of [
      'gero-seed/v1:',
      'gero-seed/v1:not json',
      'gero-seed/v1:[]',
      'gero-seed/v1:{"mnemonic":"a b c"}',
      'gero-seed/v1:{"mnemonic":"a b c","passphrase":""}',
      'gero-seed/v1:{"mnemonic":"a b c","passphrase":1}',
      'gero-seed/v1:{"mnemonic":"a b c","passphrase":"p","extra":true}',
    ]) {
      expect(() => openSeedText(text), text).toThrow(InvalidSeedSecretError);
    }
  });
});
