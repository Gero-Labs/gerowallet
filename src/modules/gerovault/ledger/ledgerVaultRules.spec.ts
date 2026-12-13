// The rules a Ledger-held vault key shares between the worker and the pages (GV-105): the minimum
// app version, and the attestation rebuilt from the device's CIP-8 answer.
import { beforeAll, describe, expect, it } from 'vitest';
import { canonicalAttestation, verifyAttestation, deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes } from '@/shared/gerovault';
import { fakeLedger, type FakeLedger } from './__fixtures__/fakeLedger';
import {
  LEDGER_VAULT_MIN_APP_LABEL,
  LedgerVaultError,
  ledgerAppMeetsVaultMinimum,
  ledgerAttestationOf,
  ledgerAttestationPath,
  ledgerDRepPossessionPath,
  readSignedDigest,
} from './ledgerVaultRules';

let device: FakeLedger;
let credential: string;
const subject = { kind: 'invite' as const, digest: 'c3'.repeat(32), network: 'preprod' as const };

beforeAll(async () => {
  device = await fakeLedger();
  const keys = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(device.multisigAccountKey)), 4);
  credential = (await vaultKeyHashes(keys)).payment;
});

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof LedgerVaultError ? error.code : 'OTHER';
  }
}

describe('the minimum Cardano app', () => {
  it('is 8.0.4, the first app with the DRep role under 1854\'', () => {
    expect(LEDGER_VAULT_MIN_APP_LABEL).toBe('8.0.4');
    expect(ledgerAppMeetsVaultMinimum({ major: 8, minor: 0, patch: 4 })).toBe(true);
    expect(ledgerAppMeetsVaultMinimum({ major: 8, minor: 0, patch: 11 })).toBe(true);
    expect(ledgerAppMeetsVaultMinimum({ major: 8, minor: 1, patch: 0 })).toBe(true);
    expect(ledgerAppMeetsVaultMinimum({ major: 9, minor: 0, patch: 0 })).toBe(true);
  });

  it('refuses anything older or unreadable', () => {
    expect(ledgerAppMeetsVaultMinimum({ major: 8, minor: 0, patch: 3 })).toBe(false);
    expect(ledgerAppMeetsVaultMinimum({ major: 7, minor: 9, patch: 9 })).toBe(false);
    expect(ledgerAppMeetsVaultMinimum({ major: 8, minor: 0 })).toBe(false);
    expect(ledgerAppMeetsVaultMinimum({ major: 8, minor: -1, patch: 9 })).toBe(false);
    expect(ledgerAppMeetsVaultMinimum(null)).toBe(false);
  });
});

describe('the attestation rebuilt from the device answer', () => {
  it('verifies against the participant\'s credential', async () => {
    const answer = device.signMessage({ messageHex: subject.digest, signingPath: ledgerAttestationPath(4) });
    const stored = canonicalAttestation(ledgerAttestationOf(answer, subject));
    expect(stored.ok).toBe(true);
    if (stored.ok) expect(await verifyAttestation(stored.attestation, credential, subject)).toEqual({ ok: true });
  });

  it('is refused for another participant (a key at another index)', async () => {
    const answer = device.signMessage({ messageHex: subject.digest, signingPath: ledgerAttestationPath(5) });
    const stored = canonicalAttestation(ledgerAttestationOf(answer, subject));
    if (!stored.ok) throw new Error('expected a stored attestation');
    expect(await verifyAttestation(stored.attestation, credential, subject)).toEqual({ ok: false, code: 'WRONG_KEY' });
  });

  it('is refused for another digest', async () => {
    const answer = device.signMessage({ messageHex: 'd4'.repeat(32), signingPath: ledgerAttestationPath(4) });
    const stored = canonicalAttestation(ledgerAttestationOf(answer, subject));
    if (!stored.ok) throw new Error('expected a stored attestation');
    expect((await verifyAttestation(stored.attestation, credential, subject)).ok).toBe(false);
  });

  it('refuses an address field that is not the signing key\'s hash, and malformed answers', () => {
    const answer = device.signMessage({ messageHex: subject.digest, signingPath: ledgerAttestationPath(4) });
    expect(codeOf(() => ledgerAttestationOf({ ...answer, addressFieldHex: '00'.repeat(28) }, subject))).toBe('LEDGER_BAD_SIGNATURE');
    expect(codeOf(() => ledgerAttestationOf({ ...answer, signatureHex: 'zz' }, subject))).toBe('LEDGER_BAD_SIGNATURE');
    expect(readSignedDigest({ ...answer, signingPublicKeyHex: answer.signingPublicKeyHex.slice(2) })).toBeNull();
    expect(readSignedDigest(null)).toBeNull();
  });

  it('signs with the vault payment key path m/1854\'/1815\'/0\'/0/index', () => {
    const H = 0x80000000;
    expect(ledgerAttestationPath(7)).toEqual([H + 1854, H + 1815, H, 0, 7]);
  });

  it('proves a DRep key with m/1854\'/1815\'/0\'/3/index, and refuses an index that is not a vault index', () => {
    const H = 0x80000000;
    expect(ledgerDRepPossessionPath(7)).toEqual([H + 1854, H + 1815, H, 3, 7]);
    expect(ledgerDRepPossessionPath(0)).toEqual([H + 1854, H + 1815, H, 3, 0]);
    expect(() => ledgerDRepPossessionPath(-1)).toThrow();
  });
});
