// A Trezor wallet's vault key in the worker (GV-107), with a fake device from test entropy: the keys
// are the ones a software wallet of the same seed derives, another Trezor is refused with Trezor's
// own codes, the port's own failures read as the Trezor's, and an attestation is kept only when it
// verifies against this participant's credential.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, verifyAttestation, type AttestedDigest } from '@/shared/gerovault';
import { LedgerVaultError } from '@/modules/gerovault/ledger/ledgerVaultRules';
import { fakeTrezor, type FakeTrezor } from '@/modules/gerovault/trezor/__fixtures__/fakeTrezor';
import { signVaultDigest } from '@/modules/gerovault/trezor/trezorVaultDevice';
import { TrezorVaultError } from '@/modules/gerovault/trezor/trezorVaultRules';
import { openVaultKey, type LedgerKeyAuth, type VaultKeyDeps } from './inviteKeys';
import type { LedgerAttester } from './ledgerAttesters';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

// A Trezor is listed here, as a device-test build lists it (`vaultHardware.ts` leaves it out until its device test passes).
vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));
vaultHardwareList.types = ['Ledger', 'Trezor'];

const ATTESTER = '0b'.repeat(16);
let device: FakeTrezor;
let other: FakeTrezor;

beforeAll(async () => {
  device = await fakeTrezor(1);
  other = await fakeTrezor(2);
});

function trezorWallet(overrides: Partial<Wallet> = {}): Wallet {
  return { id: 9, name: 'Safe 5', chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Trezor, publicKey: device.walletPublicKey, ...overrides } as Wallet;
}

/** An attester that has `signer` sign through the page's device step, at `pathIndex` to fake the wrong key. */
function attester(signer: FakeTrezor, opts: { pathIndex?: number; fail?: Error } = {}): LedgerAttester & { asked: number[] } {
  const asked: number[] = [];
  return {
    asked,
    live: () => true,
    async attest(index, subject) {
      asked.push(index);
      if (opts.fail) throw opts.fail;
      return signVaultDigest(signer, opts.pathIndex ?? index, subject.digest);
    },
  };
}

function deps(record: Wallet, a: LedgerAttester | null): VaultKeyDeps {
  return {
    getWallets: async () => ({ [record.id]: record }),
    sessionRootKey: () => undefined,
    decryptRootKey: () => { throw new Error('a Trezor has no stored root key'); },
    ledgerAttester: id => (id === ATTESTER ? a : null),
  };
}

const auth = (from: FakeTrezor = device): { trezor: LedgerKeyAuth } => ({
  trezor: { cardanoAccountKey: from.cardanoAccountKey, multisigAccountKey: from.multisigAccountKey, attesterId: ATTESTER },
});
const subject: AttestedDigest = { kind: 'inviteAccept', digest: '6f'.repeat(32), network: 'preprod' };

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe('a Trezor wallet\'s vault key', () => {
  it('derives the keys of the device\'s account at the index, and attests through the device', async () => {
    const a = attester(device);
    const material = await openVaultKey(9, auth(), 3, deps(trezorWallet(), a));
    const expected = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(device.multisigAccountKey)), 3);
    expect(material).toMatchObject({ index: 3, payment: expected.payment, stake: expected.stake, accountKey: device.multisigAccountKey });
    const attestation = await material.attest(subject);
    expect(a.asked).toEqual([3]);
    expect(await verifyAttestation(attestation, material.credential, subject)).toEqual({ ok: true });
  });

  it('never asks the device for a DRep key proof: a Trezor never signs as a vault DRep (GV-107)', async () => {
    const a = attester(device);
    const material = await openVaultKey(9, auth(), 3, deps(trezorWallet(), a));
    expect(await codeOf(material.proveDRepKey({ kind: 'drepKey', digest: subject.digest, network: 'preprod' }))).toBe('not-supported');
    expect(a.asked).toEqual([]);
  });

  it('refuses another Trezor\'s keys, keys without a reachable device, and a Ledger\'s credential', async () => {
    expect(await codeOf(openVaultKey(9, auth(other), 0, deps(trezorWallet(), attester(other))))).toBe('TREZOR_WRONG_DEVICE');
    expect(await codeOf(openVaultKey(9, auth(), 0, deps(trezorWallet(), null)))).toBe('TREZOR_UNREACHABLE');
    // The service takes a Trezor's credential only under `trezor`.
    expect(await codeOf(openVaultKey(9, { ledger: auth().trezor }, 0, deps(trezorWallet(), attester(device))))).toBe('not-supported');
  });

  it('discards an attestation by any other key, with the Trezor\'s code', async () => {
    const material = await openVaultKey(9, auth(), 2, deps(trezorWallet(), attester(device, { pathIndex: 4 })));
    const thrown = await material.attest(subject).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(TrezorVaultError);
    expect((thrown as TrezorVaultError).code).toBe('TREZOR_WRONG_DEVICE');
  });

  it('reads the port\'s own failures (a timeout, a lost page) as the Trezor\'s, and keeps the Trezor\'s own codes', async () => {
    const timedOut = await openVaultKey(9, auth(), 0, deps(trezorWallet(), attester(device, { fail: new LedgerVaultError('LEDGER_UNREACHABLE') })));
    expect(await codeOf(timedOut.attest(subject))).toBe('TREZOR_UNREACHABLE');
    const declined = await openVaultKey(9, auth(), 0, deps(trezorWallet(), attester(device, { fail: new TrezorVaultError('TREZOR_REJECTED') })));
    expect(await codeOf(declined.attest(subject))).toBe('TREZOR_REJECTED');
  });

  it('is refused for a Trezor account other than #0', async () => {
    expect(await codeOf(openVaultKey(9, auth(), 0, deps(trezorWallet({ accountIndex: 1 }), attester(device))))).toBe('not-supported');
  });
});
