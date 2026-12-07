/**
 * The limited release's vault count (GV-37), as one device can hold it: before this device takes
 * part in another NEW vault on a capped network, it counts what it already holds and has reserved
 * there, over every wallet on this device, and refuses at the stage's count (`STAGE_VAULT_COUNT`).
 *
 * A device that holds N vaults proves the release has at least N, so this never refuses a vault
 * the stage would allow. It cannot see vaults other devices made, so a count across the release
 * belongs to the relay; this is the honest-build half, like the per-vault cap.
 *
 * Counted, by distinct id:
 * - accepted vaults of every Cardano wallet on the network, until their close-out or migration
 *   finished (`closeOut.closedAt`); a change of owners that started frees nothing by itself;
 * - keyless participations (viewer, proposer);
 * - what this device reserved and has not stored yet (`GEROVAULT_INVITE_PENDING`): open setups it
 *   started and invitations it joined, so two answers in a row cannot both take the last place.
 * Not counted: candidates (quarantined, never funded from this wallet) and removed vaults.
 *
 * A request may name what it completes (`adding`: the vault id, or the reservation key of its own
 * setup): one of them already counted means the count does not rise, so the same vault is never
 * refused twice (a re-import, a second wallet, the save of a setup this device started). And it may
 * name the one vault it replaces (`replacing`), which the CALLER has validated: a renewal of a vault
 * this wallet holds, or the successor of a change of owners stored on the old vault. Never a hint.
 *
 * It is read where a new vault is decided: when Create opens and each time it is shown, when its
 * keys are unlocked (the setup or the paste-path vault is reserved there) and at its save, when Join
 * is pressed, and when a never-used vault is imported or accepted as a candidate.
 *
 * Only the way in reads this. Spending, signing, close-out, migration, a backup claim and the
 * recovery of a vault in use never do. A store or the reservations that cannot be read give
 * `COUNT_UNKNOWN`, which refuses, as an unreadable value does for the cap.
 */
import { Blockchain, type Wallet } from '@/models/types';
import { vaultStore } from '@/db/vaultStore';
import { keylessVaultStore } from '@/db/keylessVaultStore';
import { getAllWallets } from '@/db/gero-db';
import { vaultNetworkOf, type KeylessVaultStore, type VaultRecord, type VaultStore } from '@/modules/gerovault/contracts';
import { inviteClient } from '@/modules/gerovault/invites/inviteClient';
import type { PendingVault } from '@/services/vaultInvites/inviteService';
import type { VaultNetwork } from '@/shared/gerovault';
import { releaseStage, releaseVaultCount, type ReleaseStage } from './releaseCaps';

export type { PendingVault };

export type VaultCountCheck =
  | { readonly ok: true; readonly max: number | null; readonly held: number }
  | { readonly ok: false; readonly reason: 'STAGE_FULL'; readonly stage: ReleaseStage; readonly max: number; readonly held: number }
  | { readonly ok: false; readonly reason: 'COUNT_UNKNOWN'; readonly stage: ReleaseStage; readonly max: number };

export interface StageRoomRequest {
  /** What this request completes: a vault id, or a reservation key (`setup:<setupId>`). */
  readonly adding?: readonly string[];
  /** The one vault this new one replaces, validated by the caller. */
  readonly replacing?: string;
}

/** The count as a dependency, so a screen's test hands in its own. */
export type StageRoom = (network: VaultNetwork, request?: StageRoomRequest) => Promise<VaultCountCheck>;

/** Whether a stored vault counts toward the stage: accepted, its close-out not finished. */
export function countsTowardStage(record: Pick<VaultRecord, 'status' | 'closeOut'>): boolean {
  return record.status === 'accepted' && record.closeOut?.closedAt === undefined;
}

/** Pure: whether one more vault fits, given what this device counts (null: unread). */
export function checkVaultCount(network: VaultNetwork, counted: ReadonlySet<string> | null, request: StageRoomRequest = {}): VaultCountCheck {
  const max = releaseVaultCount(network);
  const stage = releaseStage(network);
  if (max === null || stage === null) return { ok: true, max: null, held: counted?.size ?? 0 };
  if (!counted) return { ok: false, reason: 'COUNT_UNKNOWN', stage, max };
  const ids = new Set(counted);
  if (request.replacing) ids.delete(request.replacing);
  const held = ids.size;
  // Already counted: what it completes takes no new place.
  if ((request.adding ?? []).some(id => ids.has(id))) return { ok: true, max, held };
  return held < max ? { ok: true, max, held } : { ok: false, reason: 'STAGE_FULL', stage, max, held };
}

type CountWallet = Pick<Wallet, 'id' | 'chain' | 'network'>;

export interface VaultCountDeps {
  readonly wallets: () => Promise<Iterable<CountWallet>>;
  readonly vaults: Pick<VaultStore, 'list'>;
  readonly keyless: Pick<KeylessVaultStore, 'list'>;
  /** This device's open setups and joined invitations not stored yet (the worker's records). */
  readonly pending: () => Promise<readonly PendingVault[]>;
}

const defaultDeps: VaultCountDeps = {
  wallets: async () => Object.values(await getAllWallets() as Record<string, CountWallet>),
  vaults: vaultStore,
  keyless: keylessVaultStore,
  pending: async () => (await inviteClient.pendingVaults()).pending,
};

/** What this device counts toward the stage on `network`: vault ids and reservation keys. Throws when anything cannot be read. */
export async function deviceStageVaultIds(network: VaultNetwork, deps: VaultCountDeps = defaultDeps): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const wallet of await deps.wallets()) {
    if (wallet.chain !== Blockchain.CARDANO || typeof wallet.id !== 'number' || vaultNetworkOf(wallet.network) !== network) continue;
    const [keyed, keyless] = await Promise.all([deps.vaults.list(wallet.id, { network, status: 'accepted' }), deps.keyless.list(wallet.id)]);
    for (const record of keyed) if (countsTowardStage(record)) ids.add(record.vaultId);
    for (const record of keyless) if (record.network === network) ids.add(record.vaultId);
  }
  for (const reserved of await deps.pending()) {
    if (reserved.network === network) ids.add(reserved.vaultId ?? reserved.key);
  }
  return ids;
}

/** Whether this device may take part in one more new vault on `network`. Never throws; uncapped networks read nothing. */
export async function stageVaultRoom(network: VaultNetwork, request: StageRoomRequest = {}, deps: VaultCountDeps = defaultDeps): Promise<VaultCountCheck> {
  if (releaseVaultCount(network) === null) return checkVaultCount(network, null);
  let ids: Set<string> | null;
  try {
    ids = await deviceStageVaultIds(network, deps);
  } catch {
    ids = null;
  }
  return checkVaultCount(network, ids, request);
}

/** What the chain showed of a vault: nothing at its address, no transaction. Absent: not read. */
export interface UseFacts {
  readonly funded?: boolean;
  readonly used?: boolean;
}

/**
 * Accepting a candidate (an imported or restored vault): a new vault for the count only when the
 * chain was read and shows it never used. A vault in use, or one whose chain could not be read, is a
 * recovery and is never counted.
 */
export async function candidateAcceptRoom(
  candidate: Pick<VaultRecord, 'vaultId' | 'network'>,
  facts: UseFacts,
  room: StageRoom | VaultCountDeps = defaultDeps,
): Promise<VaultCountCheck> {
  if (!(facts.funded === false && facts.used === false)) return { ok: true, max: releaseVaultCount(candidate.network), held: 0 };
  const request = { adding: [candidate.vaultId] };
  return typeof room === 'function' ? room(candidate.network, request) : stageVaultRoom(candidate.network, request, room);
}

/** The i18n key of a refusal, for every screen that shows one. */
export function vaultCountRefusal(check: VaultCountCheck): string | null {
  if (!('reason' in check)) return null;
  return check.reason === 'STAGE_FULL' ? 'gerovault.release.countFull' : 'gerovault.release.countUnknown';
}
