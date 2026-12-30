// "Add account" for a recovery-phrase or Google wallet, with real key derivation:
// only the requested account's xpub comes out, from the wallet's own root key.
import { beforeAll, describe, it, expect, vi } from 'vitest';
import * as bip39 from 'bip39';
import { Bip32PrivateKey } from '@cardano-sdk/crypto';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { deriveAccountXpubs, deriveAccountXpubsFromMnemonic } from '@/shared/utils/softwareAccounts';
import { deriveBitcoinAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';
import { AddAccountError, deriveAccountXpubFlow } from './addAccountKeys';
import { UNLOCK_FREE_ATTEMPTS, UnlockThrottledError, createUnlockThrottle, throttledOpen } from './unlockGuards';

// The Midnight key manager's Cardano helpers load stores that reach for chrome messaging.
vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));

// Fixed test vectors — never used to hold funds.
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const OTHER_PHRASE = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const rootOf = (mnemonic: string) => Bip32PrivateKey.fromBip39Entropy(Buffer.from(bip39.mnemonicToEntropy(mnemonic), 'hex'), '');
const ROOT = rootOf(PHRASE);
const OTHER_ROOT = rootOf(OTHER_PHRASE);

const xpub = async (root: Bip32PrivateKey, index: number) => (await deriveAccountXpubs(root, [index]))[0].publicKey;

/** Midnight accounts #0 to #2 of PHRASE, each as its wallet record stores it (the addresses JSON). */
const MIDNIGHT = { chain: Blockchain.MIDNIGHT, network: Network.PREPROD };
let NIGHT: string[] = [];
beforeAll(async () => {
  NIGHT = (await deriveAccountXpubsFromMnemonic(PHRASE, [0, 1, 2], MIDNIGHT)).map((account) => account.publicKey);
}, 60_000);

async function wallets(): Promise<Record<number, Wallet>> {
  const base = { chain: Blockchain.CARDANO, network: Network.PREPROD, publicKey: await xpub(ROOT, 0) };
  return {
    1: { id: 1, name: 'Daily', type: WalletType.Normal, encryptionMethod: 'password', encryptedPrivateKey: 'sealed', ...base },
    2: { id: 2, name: 'Account #1', type: WalletType.Normal, encryptionMethod: 'password', ...base, publicKey: await xpub(ROOT, 1), accountIndex: 1, parentWalletId: 1 },
    3: { id: 3, name: 'Google', type: WalletType.Google, encryptionMethod: 'mpc', ...base },
    4: { id: 4, name: 'PassKey', type: WalletType.Normal, encryptionMethod: 'prf', prfEncryptedPrivateKey: 'prf-sealed', ...base },
    5: { id: 5, name: 'Ledger', type: WalletType.Ledger, ...base },
    6: { id: 6, name: 'Bitcoin', type: WalletType.Normal, chain: Blockchain.BITCOIN, network: Network.TESTNET, addressType: 'segwit', encryptionMethod: 'password', encryptedPrivateKey: 'btc-master-key', encryptedMnemonic: 'btc-sealed-phrase', publicKey: deriveBitcoinAccountXpub(PHRASE, Network.TESTNET, 'segwit', 0) },
    7: { id: 7, name: 'Bitcoin PassKey', type: WalletType.Normal, chain: Blockchain.BITCOIN, network: Network.TESTNET, encryptionMethod: 'prf', prfEncryptedMnemonic: 'prf-phrase', publicKey: deriveBitcoinAccountXpub(PHRASE, Network.TESTNET, 'segwit', 0) },
    8: { id: 8, name: 'Bitcoin Ledger', type: WalletType.Ledger, chain: Blockchain.BITCOIN, network: Network.TESTNET, publicKey: 'xpub-ledger' },
    10: { id: 10, name: 'Night', type: WalletType.Normal, ...MIDNIGHT, encryptionMethod: 'password', encryptedPrivateKey: 'night-seed', encryptedMnemonic: 'night-sealed-phrase', publicKey: NIGHT[0] },
    11: { id: 11, name: 'Account #1', type: WalletType.Normal, ...MIDNIGHT, encryptionMethod: 'password', publicKey: NIGHT[1], accountIndex: 1, parentWalletId: 10 },
    12: { id: 12, name: 'Night PassKey', type: WalletType.Normal, ...MIDNIGHT, encryptionMethod: 'prf', prfEncryptedMnemonic: 'prf-phrase', publicKey: NIGHT[0] },
  };
}

function memoryThrottle() {
  const data = new Map<string, unknown>();
  return createUnlockThrottle({
    get: async (key) => data.get(key),
    set: async (key, value) => { data.set(key, value); },
    remove: async (key) => { data.delete(key); },
  });
}

function deps(overrides: { session?: Uint8Array; root?: Bip32PrivateKey; phrase?: string } = {}) {
  const decrypted: Uint8Array[] = [];
  const throttle = memoryThrottle();
  return {
    throttled: <T>(walletId: number, open: () => Promise<T>) => throttledOpen(walletId, open, throttle)(),
    decrypted,
    getWallets: wallets,
    sessionRootKey: vi.fn((id: number) => (id === 3 ? overrides.session : undefined)),
    decryptRootKey: vi.fn((blob: string, password: string) => {
      if (blob !== 'sealed' || password !== 'right') throw new Error('wrong password');
      const bytes = Buffer.from((overrides.root ?? ROOT).bytes());
      decrypted.push(bytes);
      return bytes;
    }),
    decryptMnemonic: vi.fn((blob: string, password: string) => {
      if (!['btc-sealed-phrase', 'night-sealed-phrase'].includes(blob) || password !== 'right') throw new Error('wrong password');
      return overrides.phrase ?? PHRASE;
    }),
  };
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: AddAccountError) => error.code);

describe('deriveAccountXpubFlow', () => {
  it('returns the requested account of a recovery-phrase wallet, and wipes the root key', async () => {
    const d = deps();
    await expect(deriveAccountXpubFlow({ walletId: 1, accountIndex: 3, password: 'right' }, d)).resolves.toBe(await xpub(ROOT, 3));
    expect(d.decrypted[0].every((byte) => byte === 0)).toBe(true);
  });

  it('works from an added account, through its account #0', async () => {
    await expect(deriveAccountXpubFlow({ walletId: 2, accountIndex: 2, password: 'right' }, deps())).resolves.toBe(await xpub(ROOT, 2));
  });

  it('refuses a wrong or missing password', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 1, accountIndex: 1, password: 'wrong' }, deps()))).toBe('wrong-password');
    expect(await failure(deriveAccountXpubFlow({ walletId: 1, accountIndex: 1 }, deps()))).toBe('wrong-password');
  });

  it('refuses a root key that is not this wallet’s', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 1, accountIndex: 1, password: 'right' }, deps({ root: OTHER_ROOT })))).toBe('not-supported');
  });

  it('uses an unlocked Google session, and asks to unlock without one', async () => {
    const session = Uint8Array.from(ROOT.bytes());
    await expect(deriveAccountXpubFlow({ walletId: 3, accountIndex: 1 }, deps({ session }))).resolves.toBe(await xpub(ROOT, 1));
    expect(session).toEqual(Uint8Array.from(ROOT.bytes())); // the session's copy is left alone
    expect(await failure(deriveAccountXpubFlow({ walletId: 3, accountIndex: 1 }, deps()))).toBe('locked');
  });

  it('leaves PassKey and hardware wallets, account #0 and unknown wallets alone', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 4, accountIndex: 1 }, deps()))).toBe('not-supported');
    expect(await failure(deriveAccountXpubFlow({ walletId: 5, accountIndex: 1 }, deps()))).toBe('not-supported');
    expect(await failure(deriveAccountXpubFlow({ walletId: 1, accountIndex: 0, password: 'right' }, deps()))).toBe('not-supported');
    expect(await failure(deriveAccountXpubFlow({ walletId: 9, accountIndex: 1 }, deps()))).toBe('not-found');
    await expect(deriveAccountXpubFlow({ walletId: 1, accountIndex: 2 ** 31, password: 'right' }, deps())).rejects.toThrow();
  });
});

describe('deriveAccountXpubFlow back-off', () => {
  it.each([['the root key', 1, 1], ['the recovery phrase', 6, 6], ['the root key, asked from an added account', 2, 1]])(
    'wrong passwords for %s count toward the secrets record, then even the right one waits', async (_name, walletId, secretsId) => {
      const d = deps();
      const throttled = vi.spyOn(d, 'throttled');
      for (let n = 0; n < UNLOCK_FREE_ATTEMPTS; n++) {
        expect(await failure(deriveAccountXpubFlow({ walletId, accountIndex: 2, password: 'wrong' }, d))).toBe('wrong-password');
      }
      await expect(deriveAccountXpubFlow({ walletId, accountIndex: 2, password: 'right' }, d)).rejects.toBeInstanceOf(UnlockThrottledError);
      expect(new Set(throttled.mock.calls.map(([id]) => id))).toEqual(new Set([secretsId]));
    },
  );
});

describe('deriveAccountXpubFlow on Bitcoin', () => {
  it('derives the account from the recovery phrase, never the stored master key', async () => {
    const d = deps();
    await expect(deriveAccountXpubFlow({ walletId: 6, accountIndex: 2, password: 'right' }, d))
      .resolves.toBe(deriveBitcoinAccountXpub(PHRASE, Network.TESTNET, 'segwit', 2));
    expect(d.decryptRootKey).not.toHaveBeenCalled();
  });

  it('refuses a wrong password, and a phrase that is not this wallet’s', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 6, accountIndex: 1, password: 'wrong' }, deps()))).toBe('wrong-password');
    expect(await failure(deriveAccountXpubFlow({ walletId: 6, accountIndex: 1, password: 'right' }, deps({ phrase: OTHER_PHRASE })))).toBe('not-supported');
  });

  it('leaves Bitcoin PassKey and hardware wallets alone', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 7, accountIndex: 1, password: 'right' }, deps()))).toBe('not-supported');
    expect(await failure(deriveAccountXpubFlow({ walletId: 8, accountIndex: 1, password: 'right' }, deps()))).toBe('not-supported');
  });
});

describe('deriveAccountXpubFlow on Midnight', () => {
  it('derives the account\'s addresses from the recovery phrase, never the stored seed', async () => {
    const d = deps();
    await expect(deriveAccountXpubFlow({ walletId: 10, accountIndex: 2, password: 'right' }, d)).resolves.toBe(NIGHT[2]);
    expect(d.decryptRootKey).not.toHaveBeenCalled();
  }, 60_000);

  it('works from an added account, through its account #0', async () => {
    await expect(deriveAccountXpubFlow({ walletId: 11, accountIndex: 2, password: 'right' }, deps())).resolves.toBe(NIGHT[2]);
  }, 60_000);

  it('refuses a wrong password, and a phrase that is not this wallet\'s', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 10, accountIndex: 1, password: 'wrong' }, deps()))).toBe('wrong-password');
    expect(await failure(deriveAccountXpubFlow({ walletId: 10, accountIndex: 1, password: 'right' }, deps({ phrase: OTHER_PHRASE })))).toBe('not-supported');
  }, 60_000);

  it('leaves a Midnight PassKey wallet to the page', async () => {
    expect(await failure(deriveAccountXpubFlow({ walletId: 12, accountIndex: 1, password: 'right' }, deps()))).toBe('not-supported');
  });
});
