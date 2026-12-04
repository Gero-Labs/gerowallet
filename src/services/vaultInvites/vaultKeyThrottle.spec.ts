// Review finding P1: the two vault paths that open a password wallet's root key (the invitation's
// vault key, and the account key Create derives) go through the wallet's unlock back-off, keyed by
// the record that holds the secret: a wrong password counts, and during a wait nothing is decrypted.
import { beforeAll, describe, expect, it } from 'vitest';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { createUnlockThrottle, withUnlockThrottle, type ThrottleStorage } from '@/chrome/unlockGuards';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { OwnAccountKeyError, deriveMultisigAccountKeyFlow, type DeriveMultisigAccountKeyDeps } from '@/modules/gerovault/create/ownAccountKeyFlow';
import { openVaultKey } from './inviteKeys';

const HARDENED = 0x80000000;
let rootBytes: Uint8Array;
let accountZero: string;

beforeAll(async () => {
  await ready();
  const root = Bip32PrivateKey.fromBip39Entropy(Buffer.alloc(16, 2), '');
  rootBytes = Uint8Array.from(root.bytes());
  const zero = root.derive([HARDENED + 1852, HARDENED + 1815, HARDENED]).toPublic().hex();
  accountZero = accountXpub(zero.slice(0, 64), zero.slice(64), cardanoAccountPath(0)).publicKey;
});

const record = (): Wallet => ({
  id: 7, name: 'Test', chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal,
  encryptionMethod: 'password', encryptedPrivateKey: 'sealed', publicKey: accountZero,
}) as Wallet;

function memory(): ThrottleStorage {
  const map = new Map<string, unknown>();
  return { get: async k => map.get(k), set: async (k, v) => { map.set(k, v); }, remove: async k => { map.delete(k); } };
}

function deps() {
  const throttle = createUnlockThrottle(memory(), () => 1_000_000);
  let decrypts = 0;
  const d: DeriveMultisigAccountKeyDeps & { decrypts: () => number } = {
    getWallets: async () => ({ 7: record() }),
    sessionRootKey: () => undefined,
    decryptRootKey: (_sealed, password) => {
      decrypts++;
      if (password !== 'right') throw new Error('bad password');
      return Uint8Array.from(rootBytes);
    },
    throttle: (walletId, attempt, outcome) => withUnlockThrottle(walletId, attempt, outcome, throttle),
    decrypts: () => decrypts,
  };
  return d;
}

async function failure(p: Promise<unknown>): Promise<OwnAccountKeyError> {
  try {
    await p;
  } catch (error) {
    return error as OwnAccountKeyError;
  }
  throw new Error('expected a refusal');
}

const PATHS = {
  'the invitation vault key': (d: ReturnType<typeof deps>, password: string) => openVaultKey(7, { password }, 0, d),
  'the account key Create derives': (d: ReturnType<typeof deps>, password: string) => deriveMultisigAccountKeyFlow({ walletId: 7, password }, d),
};

describe.each(Object.entries(PATHS))('%s', (_name, open) => {
  it('counts wrong passwords toward the wallet\'s back-off, then refuses without decrypting and says how long', async () => {
    const d = deps();
    let error: OwnAccountKeyError | undefined;
    for (let i = 0; i < 20; i++) {
      error = await failure(open(d, 'wrong'));
      if (error.code === 'throttled') break;
      expect(error.code).toBe('wrong-password');
    }
    expect(error?.code).toBe('throttled');
    expect(error?.retryAfterMs).toBeGreaterThan(0);
    // During the wait even the right password is not tried.
    const before = d.decrypts();
    expect((await failure(open(d, 'right'))).code).toBe('throttled');
    expect(d.decrypts()).toBe(before);
  });

  it('opens with the right password while no wait is running', async () => {
    await expect(open(deps(), 'right')).resolves.toBeTruthy();
  });
});
