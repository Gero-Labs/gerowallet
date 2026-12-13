// The rules a Keystone vault key shares between page and worker (GV-108): the placeholder signer is
// never under the device's own fingerprint, the attestation is the expired transaction of
// `attestation.ts` as a full transaction, and a relayed answer is taken only in its exact shape.
import { describe, expect, it } from 'vitest';
import { expiredTxAuxiliaryData, expiredTxBody, expiredTxBodyHash, type AttestedDigest } from '@/shared/gerovault';
import {
  keystoneAttestationOf,
  keystoneAttestationTx,
  keystoneFingerprint,
  keystonePlaceholderSigner,
  keystoneVaultFailure,
  readKeystoneSignedTx,
} from './keystoneVaultRules';
import { txIdOf } from './keystoneVaultDevice';

const subject: AttestedDigest = { kind: 'binding', digest: '3c'.repeat(32), network: 'mainnet' };
const credential = '4d'.repeat(28);

describe('the Keystone vault rules', () => {
  it('flips every bit of the fingerprint for the 1852\' placeholder, and refuses a malformed fingerprint', () => {
    expect(keystonePlaceholderSigner('A1B2C3D4', credential)).toEqual({ keyHash: credential, xfp: '5e4d3c2b', keyPath: "m/1852'/1815'/0'/2/0" });
    expect(keystonePlaceholderSigner('00000000', credential).xfp).toBe('ffffffff');
    expect(keystoneFingerprint({ xfp: 'A1B2C3D4' })).toBe('a1b2c3d4');
    for (const xfp of [undefined, '', 'a1b2c3', 'g1b2c3d4', 12345678]) {
      expect(() => keystoneFingerprint({ xfp })).toThrow(expect.objectContaining({ code: 'KEYSTONE_NO_FINGERPRINT' }));
    }
  });

  it('builds the attestation transaction from the expired body, an empty witness set and the digest metadata', () => {
    const tx = keystoneAttestationTx(credential, subject);
    const body = expiredTxBody(credential, subject);
    expect(tx).toBe(`84${body}a0f5${expiredTxAuxiliaryData(subject)}`);
    expect(txIdOf(body)).toBe(expiredTxBodyHash(credential, subject));
  });

  it('reads only an expired-transaction answer of the right shape', () => {
    const ok = { method: 'expiredTx', vkeyHex: 'AB'.repeat(32), signatureHex: 'cd'.repeat(64) };
    expect(readKeystoneSignedTx(ok)).toEqual({ method: 'expiredTx', vkeyHex: 'ab'.repeat(32), signatureHex: 'cd'.repeat(64) });
    expect(readKeystoneSignedTx({ ...ok, method: 'cip8' })).toBeNull();
    expect(readKeystoneSignedTx({ ...ok, vkeyHex: 'ab' })).toBeNull();
    expect(readKeystoneSignedTx({ signatureHex: '11'.repeat(64), signingPublicKeyHex: '22'.repeat(32), addressFieldHex: '33'.repeat(28) })).toBeNull();
    expect(() => keystoneAttestationOf({ ...ok, signatureHex: 'x' } as never, credential, subject)).toThrow(expect.objectContaining({ code: 'KEYSTONE_BAD_SIGNATURE' }));
  });

  it('reads any failure as its own code or "unreachable"', () => {
    expect(keystoneVaultFailure({ code: 'KEYSTONE_CANCELLED' }).code).toBe('KEYSTONE_CANCELLED');
    expect(keystoneVaultFailure({ code: 'LEDGER_REJECTED' }).code).toBe('KEYSTONE_UNREACHABLE');
    expect(keystoneVaultFailure(new Error('x')).code).toBe('KEYSTONE_UNREACHABLE');
  });
});
