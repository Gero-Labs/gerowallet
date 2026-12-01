/**
 * The wallet records that hold the same CIP-1854 vault keys (GV-15).
 *
 * CIP-0146 fixes the multisig account at `m/1854'/1815'/0'`, so the vault keys belong to the root
 * key, not to one wallet record. One recovery phrase can be stored twice (restored again, or
 * imported on purpose), and both records then derive the same vault key at every index. An index
 * allocated from one record's vaults alone can be the index the other record already uses, and two
 * vaults at one index share their payment and stake keys.
 *
 * The identity used here is the record's stored CIP-1852 account #0 key (`wallet.publicKey`,
 * compared with `isSameWalletKey`). Only an account #0 record holds vaults (`canHoldVaultKeys`),
 * and `multisigAccountKeyOfRoot` derives the vault account key only from a root key that derives
 * that very account #0 key. So two records that can derive vault keys share a CIP-1854 account key
 * exactly when they share `publicKey`: both are the hardened children of one root key. The vault
 * account key itself is not usable here: it is never stored, and the other record's would need its
 * own credential.
 *
 * The network is not part of the identity: the CIP-1854 keys are the same on every network, so a
 * preprod and a mainnet record of one phrase share them too.
 *
 * Kept free of page-only imports, so the background (the invitation service) can use it as well.
 */
import { Blockchain, type Wallet } from '@/models/types';
import { isSameWalletKey } from '@/db/walletIdentity';
import type { VaultIndexRow, VaultStore } from '@/modules/gerovault/contracts';

/** A record of the same vault keys could not be read, so no index can be chosen safely. */
export class VaultKeyGroupError extends Error {
  readonly code = 'KEY_GROUP_UNAVAILABLE';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VaultKeyGroupError';
  }
}

export type KeyGroupWallet = Pick<Wallet, 'id' | 'chain' | 'publicKey'>;

/**
 * The ids of the other records that derive wallet `walletId`'s CIP-1854 account key, from the
 * wallet list (`getAllWallets()` or an array). Throws `VaultKeyGroupError` when a list that holds
 * records does not hold `walletId`, or that record has no key to compare: an unknown group is never
 * answered as empty. An empty list (no wallet list written yet) holds no other record, so it
 * answers none, as `knownVaults.ts` does for the same case. `null` or `undefined` is not a list.
 */
export function sameVaultKeyWalletIds(
  walletId: number,
  wallets: Readonly<Record<number, KeyGroupWallet>> | readonly KeyGroupWallet[] | null | undefined,
): number[] {
  if (wallets === null || typeof wallets !== 'object') throw new VaultKeyGroupError('The wallet list could not be read');
  const list: readonly KeyGroupWallet[] = Array.isArray(wallets)
    ? wallets
    : Object.values(wallets as Record<number, KeyGroupWallet>);
  if (list.length === 0) return [];
  const own = list.find(w => w?.id === walletId);
  if (!own) throw new VaultKeyGroupError('This wallet is not in the wallet list');
  if (own.chain !== Blockchain.CARDANO || !own.publicKey?.trim()) throw new VaultKeyGroupError('This wallet has no Cardano account key to compare');
  // Any record with this key counts, whatever its type or stored chain: counting one too many only
  // skips an index, missing one shares keys.
  const ids = list
    .filter(w => !!w && w.id !== walletId && isSameWalletKey(Blockchain.CARDANO, own.publicKey, w.publicKey))
    .map(w => w.id);
  if (!ids.every(id => Number.isSafeInteger(id) && id >= 0)) throw new VaultKeyGroupError('A wallet of the same keys has no readable id');
  return [...new Set(ids)].sort((a, b) => a - b);
}

/**
 * Every index the records `walletIds` hold, any status, removed vaults included (a removed vault
 * keeps its keys, in the other record as in this one). Any record whose store cannot be read makes
 * this throw `VaultKeyGroupError`, never answer with that record's vaults left out.
 */
export async function vaultsOfRecords(store: Pick<VaultStore, 'indexes'>, walletIds: readonly number[]): Promise<VaultIndexRow[]> {
  const all: VaultIndexRow[] = [];
  for (const id of walletIds) {
    let rows: readonly VaultIndexRow[];
    try {
      rows = await store.indexes(id);
    } catch (error) {
      throw new VaultKeyGroupError('The vaults of another wallet of the same keys could not be read', { cause: error });
    }
    all.push(...rows);
  }
  return all;
}

/**
 * Every index wallet `walletId`'s CIP-1854 keys hold: its own vaults, and those of every other
 * record of the same keys in `wallets`. What an allocation outside the create screen reads (the
 * invitation service in the background). Throws when the group or any of its stores cannot be read.
 */
export async function indexesOfKeyGroup(
  store: Pick<VaultStore, 'indexes'>,
  walletId: number,
  wallets: Parameters<typeof sameVaultKeyWalletIds>[1],
): Promise<VaultIndexRow[]> {
  const others = sameVaultKeyWalletIds(walletId, wallets);
  return [...await store.indexes(walletId), ...await vaultsOfRecords(store, others)];
}

/** Resolves the other records' ids through `resolve`, with any failure as `VaultKeyGroupError`. */
export async function resolveSameKeyWalletIds(resolve: (() => Promise<readonly number[]>) | undefined): Promise<readonly number[]> {
  if (!resolve) return [];
  try {
    return await resolve();
  } catch (error) {
    if (error instanceof VaultKeyGroupError) throw error;
    throw new VaultKeyGroupError('The wallet list could not be read', { cause: error });
  }
}
