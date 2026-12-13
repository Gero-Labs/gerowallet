/**
 * The vault's stake account, as the chain reports it: whether its stake script is registered, the
 * pool and the vote delegate it points at, and the rewards it can withdraw. Read through gero-backend's
 * account route, the one the wallet reads its own stake account from.
 *
 * A display and a builder input, never proof: the builder puts the reward balance in the body, and
 * the ledger refuses a withdrawal that is not the whole balance, or a deregistration that leaves
 * rewards behind. A reply that does not read as an account is refused here rather than shown as
 * "not staking".
 */
import { Api } from '@/api/api';
import networks from '@/utils/networks';

export interface VaultStakeAccount {
  /** The stake script is registered (a deposit was paid and not yet returned). */
  readonly registered: boolean;
  /** The pool it delegates to (pool1…), or null. */
  readonly poolId: string | null;
  /** The vote delegate (a DRep id, or one of the two predefined options), or null. */
  readonly drepId: string | null;
  /** Rewards the vault can withdraw now. */
  readonly rewardsLovelace: bigint;
}

/** Reads the account record of a reward address (bech32). */
export type StakeAccountSource = (rewardAccount: string) => Promise<unknown>;

const POOL_ID = /^pool1[02-9ac-hj-np-z]{50,60}$/;
const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;

function optionalText(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new TypeError(`The stake account's ${field} does not read`);
  return value;
}

/** The account record as a `VaultStakeAccount`. Throws when it does not read as one. */
export function parseStakeAccount(raw: unknown): VaultStakeAccount {
  if (!raw || typeof raw !== 'object') throw new TypeError('The stake account does not read');
  const row = raw as Record<string, unknown>;
  if (typeof row['active'] !== 'boolean') throw new TypeError('The stake account does not say whether it is registered');
  const poolId = optionalText(row['pool_id'], 'pool');
  if (poolId !== null && !POOL_ID.test(poolId)) throw new TypeError('The stake account names a pool that does not read');
  const drepId = optionalText(row['drep_id'], 'vote delegate');
  const amount = row['withdrawable_amount'];
  const text = typeof amount === 'number' && Number.isSafeInteger(amount) ? String(amount) : amount;
  if (typeof text !== 'string' || !DECIMAL.test(text)) throw new TypeError('The stake account\'s rewards do not read');
  return Object.freeze({ registered: row['active'], poolId, drepId, rewardsLovelace: BigInt(text) });
}

/** The wallet's own account reader for the logged wallet's chain and network. */
export function walletStakeAccountSource(wallet: { chain: string; network: string }): StakeAccountSource {
  const api = new Api(wallet, networks.resolveDefaultProvider(wallet.chain, wallet.network));
  // `true`: an address the chain has never seen reads as unregistered, not as an error.
  return rewardAccount => api.getAccountInfo(rewardAccount, true);
}

/** The vault's reward history, by its reward address: the provider's rows (`rewardMath.parseRewardRows`). */
export type RewardHistorySource = (rewardAccount: string) => Promise<unknown>;

/** The wallet's own reward history reader (gero-backend `/api/account/rewards`, every page). */
export function walletRewardHistorySource(wallet: { chain: string; network: string }): RewardHistorySource {
  const api = new Api(wallet, networks.resolveDefaultProvider(wallet.chain, wallet.network));
  return rewardAccount => api.getAccountRewards(rewardAccount);
}

export async function readVaultStakeAccount(rewardAccount: string, source: StakeAccountSource): Promise<VaultStakeAccount> {
  return parseStakeAccount(await source(rewardAccount));
}
