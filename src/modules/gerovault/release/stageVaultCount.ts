/**
 * The limited release's vault count (GV-37), as one device can hold it: before this device takes
 * part in another NEW vault on a capped network (Create, Join by invitation, importing a recovery
 * package of a vault the chain has never seen), it counts the vaults it already holds there, over
 * every wallet on this device, and refuses at the stage's count (`STAGE_VAULT_COUNT`).
 *
 * A device that holds N vaults proves the release has at least N, so this never refuses a vault
 * the stage would allow. It cannot see vaults other devices made, so a count across the release
 * belongs to the relay; this is the honest-build half, like the per-vault cap.
 *
 * Counted, by distinct vault id: accepted vaults of every Cardano wallet on the network, and keyless
 * participations (viewer, proposer). Not counted: candidates (quarantined, never funded from this
 * wallet), removed vaults, a vault whose close-out or migration finished (`closeOut.closedAt`), a
 * vault being replaced by a change of owners (`ownerChange`), and the vault `replacing` names (a
 * renewal's old vault). So a successor is never refused for the vault it replaces.
 *
 * Only the way in reads this. Spending, signing, close-out, migration, a backup claim and the
 * recovery of a vault in use never do. A store that cannot be read gives `COUNT_UNKNOWN`, which
 * refuses, as an unreadable value does for the cap.
 */
import { Blockchain, type Wallet } from '@/models/types';
import { vaultStore } from '@/db/vaultStore';
import { keylessVaultStore } from '@/db/keylessVaultStore';
import { getAllWallets } from '@/db/gero-db';
import { vaultNetworkOf, type KeylessVaultStore, type VaultRecord, type VaultStore } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';
import { releaseStage, releaseVaultCount, type ReleaseStage } from './releaseCaps';

export type VaultCountCheck =
  | { readonly ok: true; readonly max: number | null; readonly held: number }
  | { readonly ok: false; readonly reason: 'STAGE_FULL'; readonly stage: ReleaseStage; readonly max: number; readonly held: number }
  | { readonly ok: false; readonly reason: 'COUNT_UNKNOWN'; readonly stage: ReleaseStage; readonly max: number };

/** Whether a vault still counts toward the stage: accepted, not closed out, not being replaced. */
export function countsTowardStage(record: Pick<VaultRecord, 'status' | 'closeOut' | 'ownerChange'>): boolean {
  return record.status === 'accepted' && record.closeOut?.closedAt === undefined && record.ownerChange === undefined;
}

/** Pure: whether one more vault fits, given the ids this device holds (null: unread). */
export function checkVaultCount(network: VaultNetwork, heldVaultIds: ReadonlySet<string> | null): VaultCountCheck {
  const max = releaseVaultCount(network);
  const stage = releaseStage(network);
  if (max === null || stage === null) return { ok: true, max: null, held: heldVaultIds?.size ?? 0 };
  if (!heldVaultIds) return { ok: false, reason: 'COUNT_UNKNOWN', stage, max };
  const held = heldVaultIds.size;
  return held < max ? { ok: true, max, held } : { ok: false, reason: 'STAGE_FULL', stage, max, held };
}

type CountWallet = Pick<Wallet, 'id' | 'chain' | 'network'>;

export interface VaultCountDeps {
  readonly wallets: () => Promise<Iterable<CountWallet>>;
  readonly vaults: Pick<VaultStore, 'list'>;
  readonly keyless: Pick<KeylessVaultStore, 'list'>;
}

const defaultDeps: VaultCountDeps = {
  wallets: async () => Object.values(await getAllWallets() as Record<string, CountWallet>),
  vaults: vaultStore,
  keyless: keylessVaultStore,
};

/** The ids of the vaults on `network` this device counts toward the stage. Throws when a store cannot be read. */
export async function deviceStageVaultIds(network: VaultNetwork, replacing?: string, deps: VaultCountDeps = defaultDeps): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const wallet of await deps.wallets()) {
    if (wallet.chain !== Blockchain.CARDANO || typeof wallet.id !== 'number' || vaultNetworkOf(wallet.network) !== network) continue;
    const [keyed, keyless] = await Promise.all([deps.vaults.list(wallet.id, { network, status: 'accepted' }), deps.keyless.list(wallet.id)]);
    for (const record of keyed) if (countsTowardStage(record)) ids.add(record.vaultId);
    for (const record of keyless) if (record.network === network) ids.add(record.vaultId);
  }
  if (replacing) ids.delete(replacing);
  return ids;
}

/**
 * Whether this device may take part in one more new vault on `network`. Never throws. Uncapped
 * networks answer at once, without reading anything.
 */
export async function stageVaultRoom(network: VaultNetwork, replacing?: string, deps: VaultCountDeps = defaultDeps): Promise<VaultCountCheck> {
  if (releaseVaultCount(network) === null) return checkVaultCount(network, null);
  let ids: Set<string> | null;
  try {
    ids = await deviceStageVaultIds(network, replacing, deps);
  } catch {
    ids = null;
  }
  return checkVaultCount(network, ids);
}

/** The i18n key and arguments of a refusal, for every screen that shows one. */
export function vaultCountRefusal(check: VaultCountCheck): { key: string; args: Record<string, unknown> } | null {
  if (!('reason' in check)) return null;
  if (check.reason === 'STAGE_FULL') return { key: 'gerovault.release.countFull', args: { max: check.max } };
  return { key: 'gerovault.release.countUnknown', args: {} };
}
