// A Keystone wallet's vault key (GV-108), end to end with a fake device from test entropy: the page
// exports the account keys by QR code and has the device sign an expired transaction; the worker
// rebuilds the method 1 attestation and keeps it only when it verifies against this participant's
// credential. Another Keystone, a Ledger-form answer and a witness by any other key are refused, and
// so is every Keystone in a build that does not list it for vault keys (VAULT_KEY_HARDWARE_WALLET_TYPES).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { ATTESTATION_METHOD, deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, verifyAttestation, type AttestedDigest } from '@/shared/gerovault';
import { NativeBuffer, fakeKeystone, type FakeKeystone } from '@/modules/gerovault/keystone/__fixtures__/fakeKeystone';
import { createKeystoneVault } from '@/modules/gerovault/keystone/keystoneAttester';
import { keystoneWire } from '@/modules/gerovault/keystone/keystoneVaultDevice';
import { KeystoneVaultError } from '@/modules/gerovault/keystone/keystoneVaultRules';
import type { KeystonePrompt } from '@/modules/gerovault/keystone/keystonePrompt';
import { openVaultKey, type LedgerKeyAuth, type VaultKeyDeps } from './inviteKeys';
import type { LedgerAttester } from './ledgerAttesters';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

const ATTESTER = '0c'.repeat(16);
let device: FakeKeystone;
let other: FakeKeystone;
let twin: FakeKeystone;

beforeAll(async () => {
  vaultHardwareList.types = [WalletType.Ledger, WalletType.Keystone];
  keystoneWire.bytes = data => (typeof data === 'string' ? NativeBuffer.from(data, 'hex') : NativeBuffer.from(data));
  device = await fakeKeystone(1);
  other = await fakeKeystone(2, 'b1b2b3b4');
  // Another seed behind the same fingerprint: only the keys tell them apart.
  twin = await fakeKeystone(3);
});

function keystoneWallet(overrides: Partial<Wallet> = {}): Wallet {
  return { id: 11, name: 'K3', chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Keystone, publicKey: device.walletPublicKey, xfp: device.xfp, ...overrides } as Wallet;
}

/** The page side with `signer` answering every QR code, as the camera would read it. */
function page(signer: FakeKeystone) {
  const shown: KeystonePrompt[] = [];
  const vault = createKeystoneVault({ ask: async prompt => { shown.push(prompt); return signer.answer(prompt.request); } });
  return { vault, shown };
}

/** The worker's view of the page's attester, wired straight to the page's own `attest`. */
function attester(p: ReturnType<typeof page>, live = () => true): LedgerAttester {
  let reqId = 0;
  return {
    live,
    attest: (index, subject) => p.vault.attest({ type: 'attest', reqId: ++reqId, index, kind: subject.kind, digest: subject.digest, network: subject.network }),
  };
}

function deps(record: Wallet, a: LedgerAttester | null): VaultKeyDeps {
  return {
    getWallets: async () => ({ [record.id]: record }),
    sessionRootKey: () => undefined,
    decryptRootKey: () => { throw new Error('a Keystone has no stored root key'); },
    ledgerAttester: id => (id === ATTESTER ? a : null),
  };
}

async function keystoneAuth(p: ReturnType<typeof page>, wallet = keystoneWallet()): Promise<{ keystone: LedgerKeyAuth }> {
  const keys = await p.vault.exportOwnKeys(wallet as never);
  return { keystone: { cardanoAccountKey: keys.cardanoAccountKey, multisigAccountKey: keys.multisigAccountKey, attesterId: ATTESTER } };
}

const subject: AttestedDigest = { kind: 'inviteAccept', digest: '7a'.repeat(32), network: 'preprod' };

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe('a Keystone wallet\'s vault key', () => {
  it('derives the device account\'s keys and attests with an expired transaction the device signed in full', async () => {
    const p = page(device);
    const material = await openVaultKey(11, await keystoneAuth(p), 4, deps(keystoneWallet(), attester(p)));
    const expected = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(device.multisigAccountKey)), 4);
    expect(material).toMatchObject({ index: 4, payment: expected.payment, stake: expected.stake, accountKey: device.multisigAccountKey });

    const attestation = await material.attest(subject);
    expect(attestation.method).toBe(ATTESTATION_METHOD.EXPIRED_TX);
    expect(await verifyAttestation(attestation, material.credential, subject)).toEqual({ ok: true });
    // The QR codes the owner saw: the key export, then a full sign request at the payment key.
    expect(p.shown.map(s => s.step)).toEqual(['export', 'attest']);
    expect(p.shown[1]).toMatchObject({ path: "m/1854'/1815'/0'/0/4", digest: subject.digest, request: { type: 'cardano-sign-request' } });
    expect(device.lastSigned()).toEqual(["1854'/1815'/0'/0/4"]);
  });

  it('refuses another Keystone, at the fingerprint and at the keys', async () => {
    expect(await codeOf(page(other).vault.exportOwnKeys(keystoneWallet() as never))).toBe('KEYSTONE_WRONG_DEVICE');
    expect(await codeOf(page(twin).vault.exportOwnKeys(keystoneWallet() as never))).toBe('KEYSTONE_WRONG_DEVICE');
    // Keys sent without the page's check: the worker compares account #0 itself.
    const forged = { keystone: { cardanoAccountKey: twin.cardanoAccountKey, multisigAccountKey: twin.multisigAccountKey, attesterId: ATTESTER } };
    expect(await codeOf(openVaultKey(11, forged, 0, deps(keystoneWallet(), attester(page(twin)))))).toBe('KEYSTONE_WRONG_DEVICE');
    expect(await codeOf(page(device).vault.exportOwnKeys(keystoneWallet({ xfp: undefined } as Partial<Wallet>) as never))).toBe('KEYSTONE_NO_FINGERPRINT');
  });

  it('needs a reachable page, and never takes a Ledger credential or a Ledger-form answer', async () => {
    const p = page(device);
    const auth = await keystoneAuth(p);
    expect(await codeOf(openVaultKey(11, auth, 0, deps(keystoneWallet(), null)))).toBe('KEYSTONE_UNREACHABLE');
    expect(await codeOf(openVaultKey(11, { ledger: auth.keystone }, 0, deps(keystoneWallet(), attester(p))))).toBe('not-supported');
    const ledgerForm: LedgerAttester = {
      live: () => true,
      attest: async () => ({ signatureHex: '11'.repeat(64), signingPublicKeyHex: '22'.repeat(32), addressFieldHex: '33'.repeat(28) }),
    };
    const material = await openVaultKey(11, auth, 0, deps(keystoneWallet(), ledgerForm));
    expect(await codeOf(material.attest(subject))).toBe('KEYSTONE_BAD_SIGNATURE');
  });

  it('keeps no witness by another key, and reports a closed QR sheet as the Keystone code', async () => {
    const p = page(device);
    const auth = await keystoneAuth(p);
    // The keys came from this wallet's Keystone; the answer from another seed behind the same fingerprint.
    const swapped = createKeystoneVault({ ask: async prompt => (prompt.step === 'export' ? device : twin).answer(prompt.request) });
    await swapped.exportOwnKeys(keystoneWallet() as never);
    const request = { type: 'attest' as const, reqId: 1, index: 0, kind: 'invite' as const, digest: subject.digest, network: 'preprod' as const };
    expect(await codeOf(swapped.attest(request))).toBe('KEYSTONE_WRONG_KEY');
    // A DRep signer is a Ledger's: the page asks the Keystone nothing for it.
    const asked: string[] = [];
    const drepVault = createKeystoneVault({ ask: async prompt => { asked.push(prompt.step); return device.answer(prompt.request); } });
    await drepVault.exportOwnKeys(keystoneWallet() as never);
    expect(await codeOf(drepVault.attest({ ...request, kind: 'drepKey', signer: 'drep' }))).toBe('KEYSTONE_WRONG_KEY');
    expect(asked).toEqual(['export']);
    // A page that relays another key's witness anyway: the worker refuses it for this participant.
    const twinPage = page(twin);
    await twinPage.vault.exportOwnKeys({ publicKey: twin.walletPublicKey, xfp: twin.xfp });
    const material = await openVaultKey(11, auth, 0, deps(keystoneWallet(), attester(twinPage)));
    expect(await codeOf(material.attest(subject))).toBe('KEYSTONE_WRONG_DEVICE');

    const cancelled = await openVaultKey(11, auth, 0, deps(keystoneWallet(), {
      live: () => true,
      attest: async () => { throw new KeystoneVaultError('KEYSTONE_CANCELLED'); },
    }));
    expect(await codeOf(cancelled.attest(subject))).toBe('KEYSTONE_CANCELLED');
  });

  it('attests only after the page read the keys, and is live only while the page is', async () => {
    const fresh = createKeystoneVault({ ask: async prompt => device.answer(prompt.request) });
    expect(await codeOf(fresh.attest({ type: 'attest', reqId: 1, index: 0, kind: 'invite', digest: subject.digest, network: 'preprod' }))).toBe('KEYSTONE_UNREACHABLE');
    let connected = true;
    const p = page(device);
    const material = await openVaultKey(11, await keystoneAuth(p), 1, deps(keystoneWallet(), attester(p, () => connected)));
    // No DRep key signature from a Keystone (GV-109 is the Ledger's): refused before the page is asked.
    expect(await codeOf(material.proveDRepKey({ kind: 'drepKey', digest: subject.digest, network: 'preprod' }))).toBe('not-supported');
    connected = false;
    expect(material.live?.()).toBe(false);
    expect(await codeOf(material.attest(subject))).toBe('locked');
    expect(await codeOf(openVaultKey(11, await keystoneAuth(page(device)), 0, deps(keystoneWallet({ accountIndex: 1 }), attester(p))))).toBe('not-supported');
  });

  it('opens no Keystone vault key in the worker in a build that does not list the Keystone', async () => {
    const p = page(device);
    const auth = await keystoneAuth(p);
    vaultHardwareList.types = [WalletType.Ledger];
    try {
      expect(await codeOf(openVaultKey(11, auth, 0, deps(keystoneWallet(), attester(p))))).toBe('not-supported');
    } finally {
      vaultHardwareList.types = [WalletType.Ledger, WalletType.Keystone];
    }
  });
});
