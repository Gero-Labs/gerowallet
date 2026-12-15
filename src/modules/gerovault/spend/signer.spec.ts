// Signing with this wallet's vault key in software: the key is the one at this wallet's own vault
// index and must be the vault's. Hardware, PassKey and Google wallets do not sign here yet. The
// background flow around it (password, sheet, wipe) is in signBundleFlow.spec.ts.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Bip32PrivateKey, Ed25519PrivateKey, Ed25519PublicKey, Ed25519PublicKeyHex, Ed25519Signature, Ed25519SignatureHex, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { WalletType } from '@/models/types';
import { signWithRootKey, signerSupport, signsVaultHere } from './signer';
import { testOwner, type TestOwner } from './__fixtures__/testVault';

const hardware = vi.hoisted(() => ({ allowed: ['Ledger'] as string[] }));
vi.mock('@/modules/gerovault/vaultHardware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/gerovault/vaultHardware')>();
  return { ...actual, isVaultKeyHardware: (type: string | null | undefined) => actual.isVaultKeyHardware(type, hardware.allowed) };
});

const TX_ID = '5a'.repeat(32);
const softwareWallet = { type: WalletType.Normal, encryptionMethod: 'password' as const, encryptedPrivateKey: 'sealed' };

let owner: TestOwner;

beforeAll(async () => {
  owner = await testOwner(4);
});

describe('vault signer', () => {
  it('signs the transaction id with the payment key at this wallet\'s vault index', async () => {
    const witness = await signWithRootKey(owner.rootKey, 4, owner.credential, TX_ID);
    expect(witness.vkey).toBe(owner.keys.payment);
    await ready();
    expect(Ed25519PublicKey.fromHex(Ed25519PublicKeyHex(witness.vkey)).verify(Ed25519Signature.fromHex(Ed25519SignatureHex(witness.signature)), HexBlob(TX_ID))).toBe(true);
  });

  it('refuses when the key at that index is not the vault\'s', async () => {
    await expect(signWithRootKey(owner.rootKey, 5, owner.credential, TX_ID)).rejects.toMatchObject({ code: 'KEY_MISMATCH' });
    await expect(signWithRootKey(owner.rootKey, 4, owner.stakeKeyHash, TX_ID)).rejects.toMatchObject({ code: 'KEY_MISMATCH' });
    await expect(signWithRootKey(owner.rootKey, 4, owner.credential, 'not-an-id')).rejects.toMatchObject({ code: 'KEY_MISMATCH' });
  });

  it('overwrites every derived key and the signing key, signed or refused', async () => {
    const realDerive = Bip32PrivateKey.prototype.derive;
    const realRaw = Bip32PrivateKey.prototype.toRawKey;
    const derived: Bip32PrivateKey[] = [];
    const raw: Ed25519PrivateKey[] = [];
    vi.spyOn(Bip32PrivateKey.prototype, 'derive').mockImplementation(function (this: Bip32PrivateKey, path: number[]) {
      const key = realDerive.call(this, path);
      derived.push(key);
      return key;
    });
    vi.spyOn(Bip32PrivateKey.prototype, 'toRawKey').mockImplementation(function (this: Bip32PrivateKey) {
      const key = realRaw.call(this);
      raw.push(key);
      return key;
    });
    try {
      await signWithRootKey(Uint8Array.from(owner.rootKey), 4, owner.credential, TX_ID);
      await expect(signWithRootKey(Uint8Array.from(owner.rootKey), 5, owner.credential, TX_ID)).rejects.toMatchObject({ code: 'KEY_MISMATCH' });
    } finally {
      vi.restoreAllMocks();
    }
    expect(derived).toHaveLength(10);
    expect(raw).toHaveLength(2);
    for (const key of [...derived, ...raw]) expect(key.bytes().every(byte => byte === 0)).toBe(true);
  });

  it('says which wallets sign here', () => {
    expect(signerSupport(softwareWallet)).toBe('software');
    // GV-106, GV-108, GV-107: a Ledger, a Keystone and a Trezor sign on the device once listed (`vaultHardware.ts`).
    expect(signerSupport({ type: WalletType.Ledger })).toBe('ledger');
    expect(signerSupport({ type: WalletType.Trezor })).toBe('hardware');
    // The Keystone signs on the device once listed (vaultHardware.ts); until then, later.
    expect(signerSupport({ type: WalletType.Keystone })).toBe('hardware');
    hardware.allowed = ['Ledger', 'Keystone', 'Trezor'];
    try {
      expect(signerSupport({ type: WalletType.Keystone })).toBe('keystone');
      expect(signerSupport({ type: WalletType.Trezor })).toBe('trezor');
    } finally {
      hardware.allowed = ['Ledger'];
    }
    expect(['software', 'passkey', 'ledger', 'keystone', 'trezor'].every(s => signsVaultHere(s as never))).toBe(true);
    expect(['hardware', 'none'].some(s => signsVaultHere(s as never))).toBe(false);
    // Off the reviewed list (vaultHardware.ts), a Ledger signs nothing for a vault either.
    hardware.allowed = [];
    try {
      expect(signerSupport({ type: WalletType.Ledger })).toBe('hardware');
    } finally {
      hardware.allowed = ['Ledger'];
    }
    expect(['software', 'passkey', 'ledger', 'keystone'].every(s => signsVaultHere(s as never))).toBe(true);
    expect(['hardware', 'none'].some(s => signsVaultHere(s as never))).toBe(false);
    expect(signerSupport({ type: WalletType.Normal, encryptionMethod: 'prf' })).toBe('passkey');
    expect(signerSupport({ type: WalletType.Normal, prfEncryptedPrivateKey: 'x', webAuthnCredentialId: 'y', encryptedPrivateKey: 'z' })).toBe('passkey');
    expect(signerSupport({ type: WalletType.Google, encryptionMethod: 'mpc' })).toBe('none');
    expect(signerSupport({ type: WalletType.Watch })).toBe('none');
    expect(signerSupport(null)).toBe('none');
  });
});
