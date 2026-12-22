// A Bitcoin wallet made with a BIP-39 passphrase: its stored key, xpub and master
// fingerprint come from the phrase with the passphrase, and the passphrase is sealed
// with the phrase under the same writer. Real (in-memory) IndexedDB, as in
// duplicateWallet.spec.ts.
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { Blockchain, Network, Theme } from '@/models/types';
import type { Wallet } from '@/models/types';
import { createNewWallet, getAllWallets, DuplicateWalletError } from '@/db/gero-db';
import { decrypt, SecretPurpose } from '@/shared/utils/crypto';
import { openSeedText } from '@/shared/utils/seedSecret';
import { bitcoinMasterFingerprint, deriveBitcoinAccountXpub, deriveBitcoinRootKey } from '@/chains/bitcoin/bitcoinKeyManager';

// Fixed test vector, never used to hold funds.
const MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PASSWORD = 'Test-Password-1!';
const SEED = { mnemonic: MNEMONIC, passphrase: 'TREZOR' };

function create(name: string, chain: string, passphrase?: string) {
  return createNewWallet(name, 'icon', Theme.GERO, MNEMONIC, PASSWORD, chain, Network.MAINNET, undefined,
    passphrase === undefined ? undefined : { bip39Passphrase: passphrase });
}

async function stored(id: number): Promise<Wallet & { xfp?: string }> {
  return ((await getAllWallets()) as Record<number, Wallet & { xfp?: string }>)[id];
}

describe('Bitcoin wallet with a BIP-39 passphrase', () => {
  it('stores the xpub and master fingerprint of the phrase with its passphrase, and seals both together', async () => {
    const id = await create('With passphrase', Blockchain.BITCOIN, 'TREZOR');
    const wallet = await stored(id);

    expect(wallet.publicKey).toBe(deriveBitcoinAccountXpub(SEED, Network.MAINNET, 'segwit'));
    expect(wallet.xfp).toBe(bitcoinMasterFingerprint(deriveBitcoinRootKey(SEED)));
    expect(openSeedText(decrypt(wallet.encryptedMnemonic!, PASSWORD, SecretPurpose.Mnemonic))).toEqual(SEED);
  });

  it('is another wallet than the phrase alone, which still stores exactly what it did', async () => {
    const id = await create('Without passphrase', Blockchain.BITCOIN);
    const wallet = await stored(id);

    expect(wallet.publicKey).toBe(deriveBitcoinAccountXpub(MNEMONIC, Network.MAINNET, 'segwit'));
    expect(wallet.xfp).toBe(bitcoinMasterFingerprint(deriveBitcoinRootKey(MNEMONIC)));
    expect(decrypt(wallet.encryptedMnemonic!, PASSWORD, SecretPurpose.Mnemonic)).toBe(MNEMONIC);
  });

  it('refuses the same phrase and passphrase twice', async () => {
    await expect(create('Again', Blockchain.BITCOIN, 'TREZOR')).rejects.toBeInstanceOf(DuplicateWalletError);
  });

  it('refuses a passphrase on any other chain', async () => {
    await expect(create('Cardano', Blockchain.CARDANO, 'TREZOR')).rejects.toThrow('Only Bitcoin wallets take a BIP-39 passphrase');
    await expect(create('Solana', Blockchain.SOLANA, 'TREZOR')).rejects.toThrow('Only Bitcoin wallets take a BIP-39 passphrase');
  });
});
