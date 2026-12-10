// A Ledger wallet's vault key in the worker (GV-105), with a fake device from test entropy: the keys
// are the ones a software wallet of the same seed derives, another Ledger is refused, and an
// attestation is kept only when it verifies against this participant's credential. The DRep key's
// possession proof (GV-109) is the device's CIP-8 signature with `3/index`, kept only when it is.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, verifyAttestation, verifyKeyPossession, type AttestedDigest } from '@/shared/gerovault';
import { fakeLedger, type FakeLedger } from '@/modules/gerovault/ledger/__fixtures__/fakeLedger';
import { LedgerVaultError, ledgerAttestationPath, ledgerDRepPossessionPath, type LedgerDigestSigner } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { openVaultKey, type LedgerKeyAuth, type VaultKeyDeps } from './inviteKeys';
import type { LedgerAttester } from './ledgerAttesters';

// The Ledger path as it works once Ledger is a reviewed vault-key type (`vaultHardware.ts`).
const hardware = vi.hoisted(() => ({ allowed: ['Ledger'] as string[] }));
vi.mock('@/modules/gerovault/vaultHardware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/gerovault/vaultHardware')>();
  return { ...actual, isVaultKeyHardware: (type: string | null | undefined) => actual.isVaultKeyHardware(type, hardware.allowed) };
});

const ATTESTER = '0a'.repeat(16);
let device: FakeLedger;
let other: FakeLedger;

beforeAll(async () => {
  device = await fakeLedger(1);
  other = await fakeLedger(2);
});

function ledgerWallet(overrides: Partial<Wallet> = {}): Wallet {
  return { id: 9, name: 'Nano', chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Ledger, publicKey: device.walletPublicKey, ...overrides } as Wallet;
}

type Asked = { index: number; subject: AttestedDigest; signer?: LedgerDigestSigner };

/**
 * An attester that signs with `signer` at the path it is asked for (or at `pathIndex`, to fake the
 * wrong key; `keyOf` to sign with the other key than the one asked).
 */
function attester(
  signer: FakeLedger,
  opts: { pathIndex?: number; live?: () => boolean; keyOf?: (asked: LedgerDigestSigner) => LedgerDigestSigner; message?: string } = {},
): LedgerAttester & { asked: Asked[] } {
  const asked: Asked[] = [];
  return {
    asked,
    live: opts.live ?? (() => true),
    async attest(index, subject, role) {
      asked.push({ index, subject, ...(role ? { signer: role } : {}) });
      const key = opts.keyOf?.(role ?? 'payment') ?? role ?? 'payment';
      const at = opts.pathIndex ?? index;
      return signer.signMessage({ messageHex: opts.message ?? subject.digest, signingPath: key === 'drep' ? ledgerDRepPossessionPath(at) : ledgerAttestationPath(at) });
    },
  };
}

function deps(record: Wallet, a: LedgerAttester | null): VaultKeyDeps {
  return {
    getWallets: async () => ({ [record.id]: record }),
    sessionRootKey: () => undefined,
    decryptRootKey: () => { throw new Error('a Ledger has no stored root key'); },
    ledgerAttester: id => (id === ATTESTER ? a : null),
  };
}

const auth = (from: FakeLedger = device): { ledger: LedgerKeyAuth } => ({
  ledger: { cardanoAccountKey: from.cardanoAccountKey, multisigAccountKey: from.multisigAccountKey, attesterId: ATTESTER },
});
const subject: AttestedDigest = { kind: 'invite', digest: '5e'.repeat(32), network: 'preprod' };
const drepSubject: AttestedDigest = { kind: 'drepKey', digest: '6f'.repeat(32), network: 'preprod' };

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe('a Ledger wallet\'s vault key', () => {
  it('derives the keys of the device\'s account at the index, and attests through the device', async () => {
    const a = attester(device);
    const material = await openVaultKey(9, auth(), 6, deps(ledgerWallet(), a));
    const expected = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(device.multisigAccountKey)), 6);
    expect(material).toMatchObject({ index: 6, payment: expected.payment, stake: expected.stake, accountKey: device.multisigAccountKey });
    expect(material.drepKey).toMatch(/^[0-9a-f]{64}$/);

    const attestation = await material.attest(subject);
    expect(a.asked).toEqual([{ index: 6, subject }]);
    expect(await verifyAttestation(attestation, material.credential, subject)).toEqual({ ok: true });
  });

  it('takes the index a chooser picks from the device\'s account key (the chain check of a new vault)', async () => {
    const a = attester(device);
    let seen: unknown;
    const material = await openVaultKey(9, auth(), async account => { seen = account; return 4; }, deps(ledgerWallet(), a));
    const expected = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(device.multisigAccountKey)), 4);
    expect(seen).toEqual(multisigAccountPublicKey(device.multisigAccountKey));
    expect(material).toMatchObject({ index: 4, payment: expected.payment, stake: expected.stake });
    await material.attest(subject);
    expect(a.asked).toEqual([{ index: 4, subject }]);
  });

  it('refuses another Ledger\'s keys, and keys without a reachable device', async () => {
    expect(await codeOf(openVaultKey(9, auth(other), 0, deps(ledgerWallet(), attester(other))))).toBe('LEDGER_WRONG_DEVICE');
    expect(await codeOf(openVaultKey(9, auth(), 0, deps(ledgerWallet(), null)))).toBe('LEDGER_UNREACHABLE');
    expect(await codeOf(openVaultKey(9, {}, 0, deps(ledgerWallet(), attester(device))))).toBe('not-supported');
    const garbled = { ledger: { ...auth().ledger, multisigAccountKey: 'zz' } };
    expect(await codeOf(openVaultKey(9, garbled, 0, deps(ledgerWallet(), attester(device))))).toBe('not-supported');
  });

  it('discards an attestation by any other key and reports it', async () => {
    const material = await openVaultKey(9, auth(), 2, deps(ledgerWallet(), attester(device, { pathIndex: 3 })));
    const thrown = await material.attest(subject).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(LedgerVaultError);
    expect((thrown as LedgerVaultError).code).toBe('LEDGER_WRONG_DEVICE');
  });

  it('is live only while the page that reaches the device is', async () => {
    let connected = true;
    const material = await openVaultKey(9, auth(), 1, deps(ledgerWallet(), attester(device, { live: () => connected })));
    expect(material.live?.()).toBe(true);
    connected = false;
    expect(material.live?.()).toBe(false);
    expect(await codeOf(material.attest(subject))).toBe('locked');
    expect(await codeOf(material.proveDRepKey(drepSubject))).toBe('locked');
  });

  it('proves the DRep key with the device CIP-8 signature at 3/index (v 2)', async () => {
    const a = attester(device);
    const material = await openVaultKey(9, auth(), 4, deps(ledgerWallet(), a));
    const proof = await material.proveDRepKey(drepSubject);
    expect(a.asked).toEqual([{ index: 4, subject: drepSubject, signer: 'drep' }]);
    expect(proof.v).toBe(2);
    expect(await verifyKeyPossession(proof.possession, material.drepKey, drepSubject.digest)).toBe(true);
  });

  it('keeps no possession proof by another key, over another message, or for anything but a DRep key', async () => {
    // The device answers with the payment key, or with the DRep key of another index.
    const payment = await openVaultKey(9, auth(), 4, deps(ledgerWallet(), attester(device, { keyOf: () => 'payment' })));
    expect(await codeOf(payment.proveDRepKey(drepSubject))).toBe('LEDGER_WRONG_DEVICE');
    const shifted = await openVaultKey(9, auth(), 4, deps(ledgerWallet(), attester(device, { pathIndex: 5 })));
    expect(await codeOf(shifted.proveDRepKey(drepSubject))).toBe('LEDGER_WRONG_DEVICE');
    const elsewhere = await openVaultKey(9, auth(), 4, deps(ledgerWallet(), attester(device, { message: '77'.repeat(32) })));
    expect(await codeOf(elsewhere.proveDRepKey(drepSubject))).toBe('LEDGER_BAD_SIGNATURE');
    const a = attester(device);
    const material = await openVaultKey(9, auth(), 4, deps(ledgerWallet(), a));
    expect(await codeOf(material.proveDRepKey(subject))).toBe('not-supported');
    expect(a.asked).toEqual([]);
  });

  it('is refused for a Ledger account other than #0', async () => {
    expect(await codeOf(openVaultKey(9, auth(), 0, deps(ledgerWallet({ accountIndex: 1 }), attester(device))))).toBe('not-supported');
  });
});
