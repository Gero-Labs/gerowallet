import { describe, it, expect } from 'vitest';
import {
  SECRET_CONFIG_KEYS,
  WALLET_RECORD_KEY_FIELDS,
  WALLET_RECORD_SECRET_FIELDS,
  redactWalletConfig,
  redactWalletRecord,
  redactWalletRecords,
  stripWalletSecrets,
  stripWalletSecretsFromAll,
} from './storageRedaction';
import { CONFIG_SECRET_FIELDS } from '@/shared/utils/walletSecretFields';
import { GROUP_SECRET_FIELDS } from '@/shared/utils/walletAccount';
import { PRIVATE_CONFIG_KEYS } from '@/db/loaders/walletLoader';
import { SUBMIT_API_AUTH_CONFIG_KEY } from '@/shared/utils/submitApiConfig';

const record = {
  id: 3,
  name: 'Main',
  chain: 'Cardano',
  publicKey: 'xpub1',
  encryptionMethod: 'prf',
  webAuthnCredentialId: 'cred',
  encryptedPrivateKey: 'k',
  encryptedMnemonic: 'm',
  prfEncryptedPrivateKey: 'pk',
  prfEncryptedMnemonic: 'pm',
  prfSpendingPassword: 'hash',
  mpcDeviceShare: 's',
  mpcDeviceShareNext: 'sn',
};

describe('storage redaction', () => {
  it('takes every encrypted secret, secret hash and account key off a wallet record and keeps the rest', () => {
    const redacted = redactWalletRecord(record);
    WALLET_RECORD_SECRET_FIELDS.forEach((field) => expect(redacted).not.toHaveProperty(field));
    WALLET_RECORD_KEY_FIELDS.forEach((field) => expect(redacted).not.toHaveProperty(field));
    expect(redacted).toEqual({ id: 3, name: 'Main', chain: 'Cardano', encryptionMethod: 'prf', webAuthnCredentialId: 'cred' });
    // The store keeps its own copy.
    expect(record.encryptedPrivateKey).toBe('k');
    expect(record.publicKey).toBe('xpub1');
  });

  it('returns a record without secrets or keys unchanged, and passes null through', () => {
    const plain = { id: 1, name: 'Watch' };
    expect(redactWalletRecord(plain)).toBe(plain);
    expect(redactWalletRecord(null)).toBeNull();
  });

  it('redacts every record of a wallet map', () => {
    const out = redactWalletRecords({ 3: record, 4: { ...record, id: 4 } });
    expect(JSON.stringify(out)).not.toMatch(/"(k|m|pk|pm|hash|s|sn|xpub1)"/);
    expect(Object.keys(out)).toEqual(['3', '4']);
  });

  it('takes the account key off whatever a chain keeps in it', () => {
    // Midnight keeps the account's addresses there, with the Cardano account key beside them.
    const midnight = { id: 5, chain: 'Midnight', publicKey: JSON.stringify({ unshielded: 'mn_addr1', cardanoXpub: 'xpub-twin' }) };
    expect(JSON.stringify(redactWalletRecord(midnight))).not.toContain('xpub-twin');
    expect(redactWalletRecord({ id: 6, chain: 'Bitcoin', publicKey: 'zpub6' })).toEqual({ id: 6, chain: 'Bitcoin' });
  });

  it('takes a hardware wallet\'s exported key (public key and chain code) off its record', () => {
    // walletAccount.accountXpub (Ledger, Trezor, Keystone): public key + chain code is the xpub.
    const cardano = {
      id: 7, chain: 'Cardano', type: 'Ledger', publicKey: 'xpub1hw',
      keys: [{ chainCode: 'cc'.repeat(32), path: "m/1852'/1815'/0'", publicKey: 'ab'.repeat(32) }],
    };
    // StepConnect (Bitcoin Ledger): the xpub itself.
    const bitcoin = { id: 8, chain: 'Bitcoin', type: 'Ledger', publicKey: 'zpub-hw', keys: [{ publicKey: 'zpub-hw', chainCode: '', path: "m/84'/0'/0'" }] };

    expect(redactWalletRecord(cardano)).toEqual({ id: 7, chain: 'Cardano', type: 'Ledger' });
    expect(redactWalletRecord(bitcoin)).toEqual({ id: 8, chain: 'Bitcoin', type: 'Ledger' });
    const stored = JSON.stringify(redactWalletRecords({ 7: cardano, 8: bitcoin }));
    expect(stored).not.toContain('cc'.repeat(32));
    expect(stored).not.toContain('ab'.repeat(32));
    expect(stored).not.toContain('zpub-hw');

    // The extension's own copy keeps it.
    expect(stripWalletSecrets(cardano)).toEqual(cardano);
  });

  it('keeps the account key in the copy only the extension can read, without the secrets', () => {
    const own = stripWalletSecrets(record);
    WALLET_RECORD_SECRET_FIELDS.forEach((field) => expect(own).not.toHaveProperty(field));
    expect(own).toEqual({ id: 3, name: 'Main', chain: 'Cardano', publicKey: 'xpub1', encryptionMethod: 'prf', webAuthnCredentialId: 'cred' });
    expect(stripWalletSecrets(null)).toBeNull();

    const all = stripWalletSecretsFromAll({ 3: record, 4: { ...record, id: 4 } });
    expect(JSON.stringify(all)).not.toMatch(/"(k|m|pk|pm|hash|s|sn)"/);
    expect(Object.values(all).map((w) => w.publicKey)).toEqual(['xpub1', 'xpub1']);
    expect(stripWalletSecretsFromAll(null)).toEqual({});
  });

  it('takes the secret config rows off a config map', () => {
    const config = Object.fromEntries([...SECRET_CONFIG_KEYS, SUBMIT_API_AUTH_CONFIG_KEY, 'currency'].map((k) => [k, `v-${k}`]));
    expect(redactWalletConfig(config)).toEqual({ currency: 'v-currency' });
  });

  it('covers every password-encrypted config secret (walletSecretFields.ts)', () => {
    CONFIG_SECRET_FIELDS.forEach(({ key }) => expect(SECRET_CONFIG_KEYS).toContain(key));
  });

  it('keeps every secret config row out of walletStore (ConfigLoader)', () => {
    SECRET_CONFIG_KEYS.forEach((key) => expect(PRIVATE_CONFIG_KEYS.has(key)).toBe(true));
  });

  it('redacts every encrypted group secret', () => {
    // GROUP_SECRET_FIELDS also lists identifiers the pages need (encryptionMethod,
    // webAuthnCredentialId, …); the encrypted ones must all be in the redaction list.
    const encrypted = GROUP_SECRET_FIELDS.filter((f) => /encrypted|Encrypted|Share|SpendingPassword/.test(f));
    expect(encrypted.length).toBeGreaterThan(0);
    encrypted.forEach((field) => expect(WALLET_RECORD_SECRET_FIELDS).toContain(field));
  });
});
