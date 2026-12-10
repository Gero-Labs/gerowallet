/**
 * The release stage's vault count (GV-37) in the worker: the one place it is counted, so two windows
 * cannot both take the last place. Every count runs inside the invitation service's queue
 * (`serial` in `inviteService.ts`), and what takes a place is recorded in that same step:
 *
 * - a setup this device starts (`startSetup`) and an invitation it joins as an owner (`accept`) are
 *   counted and written in one queued operation, and count from then on as reservations;
 * - a vault a PAGE writes (Create's save, the accept of a never-used candidate) is reserved first
 *   (`reserve`, a token held in memory for `RESERVATION_TTL_MS`), written, then released.
 *
 * Counted on a network, by distinct id: accepted vaults of every Cardano wallet on this device until
 * their close-out finished, keyless participations (viewer, proposer), open setups and joined
 * invitations not stored yet and not expired (the overview's rule: a setup at its `expiresAt`, an
 * invitation at its summary's `expiresAt`), and live tokens.
 *
 * A request names what it completes (`adding`: its vault id, its own setup's `setup:<id>`): those are
 * left out and the request counts as ONE place, or as none when one of them is a vault already stored
 * here (a re-import adds no vault). It may claim a replacement (`replacing`), which the worker checks
 * against the stored record each time, never the page's word: the old vault is this device's,
 * accepted, on the network, its close-out not finished, and the claim's own kind holds: a change of
 * owners (`ownerChange`) is the one stored, started at the claimed time, with no other successor; a
 * renewal (`renewal`) needs a dated backup path. One kind never stands in for the other, and no other
 * live reservation may claim the same vault. A valid replacement takes the device at most one over
 * the stage's count while the old vault drains, never more.
 *
 * The reservations are read BEFORE the stores: a page writes its vault and only then releases its
 * place, so a count either still sees the place or already sees the vault, never neither.
 *
 * Fails closed: anything that cannot be read is `COUNT_UNKNOWN`. Uncapped networks read nothing.
 * Only the way in reads this; spending, signing, close-out, migration, a backup claim and a recovery
 * never do.
 */
import { Blockchain, type Wallet } from '@/models/types';
import { vaultNetworkOf, type KeylessVaultRecord, type VaultRecord, type VaultStore } from '@/modules/gerovault/contracts';
import { renewalFrom } from '@/modules/gerovault/backup/backupCountdown';
import { releaseVaultCount } from '@/modules/gerovault/release/releaseCaps';
import type { VaultNetwork } from '@/shared/gerovault';
import { INVITE_NETWORKS, vaultNetworkOf as invitationNetworkOf, type InviteNetwork } from '@/shared/gerovault/invite/constants';
import type { StoredReceived, StoredSetup } from './inviteRecords';

/** How long a page's reservation holds its place if it is never released (a closed tab). */
export const RESERVATION_TTL_MS = 5 * 60 * 1000;

/**
 * The vault a new one replaces, as a page claims it: checked here against the stored record. A change
 * of owners names the one it carries out by its start time, so a change stopped (or stopped and
 * started again) in another window frees nothing.
 */
export type ReplacementClaim =
  | { readonly kind: 'ownerChange'; readonly walletId: number; readonly vaultId: string; readonly startedAt: number }
  | { readonly kind: 'renewal'; readonly walletId: number; readonly vaultId: string };

export interface StageRequest {
  readonly network: VaultNetwork;
  /** What the request completes: a vault id, or a reservation key (`setup:<setupId>`). */
  readonly adding?: readonly string[];
  readonly replacing?: ReplacementClaim;
}

export type StageAnswer =
  | { readonly ok: true; readonly max: number | null; readonly held: number }
  | { readonly ok: false; readonly reason: 'STAGE_FULL'; readonly max: number; readonly held: number }
  | { readonly ok: false; readonly reason: 'COUNT_UNKNOWN'; readonly max: number };

export interface StageSources {
  readonly wallets: () => Promise<Record<number, Wallet>>;
  readonly vaults?: Pick<VaultStore, 'list' | 'get'>;
  readonly keyless?: { readonly list?: (walletId: number) => Promise<readonly KeylessVaultRecord[]> };
  readonly setups: () => Promise<readonly StoredSetup[]>;
  readonly received: () => Promise<readonly StoredReceived[]>;
  readonly now: () => number;
  readonly random: () => string;
  /** The stage's count per network: the release constants unless a test hands in its own. */
  readonly limit?: (network: VaultNetwork) => number | null;
}

interface Token {
  readonly network: VaultNetwork;
  /** What it counts as: the vault id it reserved, or its own key. */
  readonly key: string;
  readonly replacing?: string;
  readonly until: number;
}

/** A place this device counts, and the vault it claims to replace (setups and tokens can). */
interface Counted {
  readonly key: string;
  /** A vault stored on this device (accepted or keyless), not a place held for one. */
  readonly stored?: true;
  readonly replacing?: string;
}

/** A renewal's old vault has a dated backup path; a record that cannot be read has none. */
function hasBackupPath(record: VaultRecord): boolean {
  try {
    return renewalFrom(record) !== undefined;
  } catch {
    return false;
  }
}

export function createStageReservations(sources: StageSources) {
  const tokens = new Map<string, Token>();

  function liveTokens(): [string, Token][] {
    const now = sources.now();
    for (const [id, token] of tokens) if (token.until <= now) tokens.delete(id);
    return [...tokens];
  }

  /** Every place counted on `network`. Throws when anything cannot be read. */
  async function counted(network: VaultNetwork): Promise<Counted[]> {
    if (!sources.vaults) throw new Error('No vault store');
    // First: a reservation released after this read belongs to a vault written before the reads below.
    const held = liveTokens().filter(([, token]) => token.network === network);
    const out: Counted[] = [];
    for (const wallet of Object.values(await sources.wallets())) {
      if (wallet.chain !== Blockchain.CARDANO || typeof wallet.id !== 'number' || vaultNetworkOf(wallet.network) !== network) continue;
      for (const record of await sources.vaults.list(wallet.id, { network, status: 'accepted' })) {
        if (record.closeOut?.closedAt === undefined) out.push({ key: record.vaultId, stored: true });
      }
      for (const record of (await sources.keyless?.list?.(wallet.id)) ?? []) {
        if (record.network === network) out.push({ key: record.vaultId, stored: true });
      }
    }
    const nowMs = sources.now();
    const nowS = Math.floor(nowMs / 1000);
    for (const s of await sources.setups()) {
      if (s.network !== network || s.state !== 'open' || nowMs >= s.expiresAt) continue;
      out.push({ key: s.vaultId ?? `setup:${s.setupId}`, ...(s.replacing ? { replacing: s.replacing } : {}) });
    }
    for (const r of await sources.received()) {
      if (r.state !== 'accepted' || !r.join || r.join.vaultId || r.summary.role || nowS >= r.summary.expiresAt) continue;
      // An invitation names its network on the wire (`cardano-mainnet`).
      if ((INVITE_NETWORKS as readonly string[]).includes(r.network) && invitationNetworkOf(r.network as InviteNetwork) === network) out.push({ key: `join:${r.ref}` });
    }
    for (const [, token] of held) out.push({ key: token.key, ...(token.replacing ? { replacing: token.replacing } : {}) });
    return out;
  }

  /** The claim, if the stored record bears it out and nothing else claims the same vault. */
  async function validReplacement(request: StageRequest, others: readonly Counted[]): Promise<string | undefined> {
    const claim = request.replacing;
    if (!claim || !sources.vaults) return undefined;
    const record = await sources.vaults.get(claim.walletId, claim.vaultId);
    if (!record || record.status !== 'accepted' || record.network !== request.network || record.closeOut?.closedAt !== undefined) return undefined;
    if (claim.kind === 'ownerChange') {
      const change = record.ownerChange;
      if (!change || change.startedAt !== claim.startedAt) return undefined;
      if (change.successorVaultId && !(request.adding ?? []).includes(change.successorVaultId)) return undefined;
    } else if (!hasBackupPath(record)) {
      return undefined;
    }
    if (others.some(c => c.replacing === record.vaultId)) return undefined;
    return record.vaultId;
  }

  /** The answer for `request`, and what a token for it would count as. */
  async function evaluate(request: StageRequest): Promise<{ answer: StageAnswer; replacing?: string }> {
    const max = (sources.limit ?? releaseVaultCount)(request.network);
    if (max === null) return { answer: { ok: true, max: null, held: 0 } };
    let others: Counted[];
    let restored: boolean;
    let replacing: string | undefined;
    try {
      const adding = new Set(request.adding ?? []);
      const all = await counted(request.network);
      // A vault already stored here (a re-import, a second accept): it adds no place.
      restored = all.some(c => c.stored && adding.has(c.key));
      others = all.filter(c => !adding.has(c.key));
      replacing = restored ? undefined : await validReplacement(request, others);
    } catch {
      return { answer: { ok: false, reason: 'COUNT_UNKNOWN', max } };
    }
    const keys = new Set(others.map(c => c.key));
    if (replacing) keys.delete(replacing);
    const held = keys.size;
    return restored || held < max
      ? { answer: { ok: true, max, held }, ...(replacing ? { replacing } : {}) }
      : { answer: { ok: false, reason: 'STAGE_FULL', max, held } };
  }

  return {
    /**
     * Whether `request` fits, and the vault it validly replaces: for an operation that writes its
     * own reservation in the same queued step (a setup, a join). Run it in the queue.
     */
    admit: evaluate,
    /** Whether `request` fits, without taking a place. */
    async check(request: StageRequest): Promise<StageAnswer> {
      return (await evaluate(request)).answer;
    },
    /**
     * Takes a place for `request` when it fits: a token counted until released or expired, as
     * its vault id when it names one. Uncapped networks take none (`token: null`). Run it in the queue.
     */
    async reserve(request: StageRequest): Promise<{ answer: StageAnswer; token: string | null; replacing?: string }> {
      const { answer, replacing } = await evaluate(request);
      if (!answer.ok || answer.max === null) return { answer, token: null };
      const id = sources.random();
      const key = request.adding?.find(a => /^[0-9a-f]{64}$/.test(a)) ?? `reservation:${id}`;
      tokens.set(id, { network: request.network, key, ...(replacing ? { replacing } : {}), until: sources.now() + RESERVATION_TTL_MS });
      return { answer, token: id, ...(replacing ? { replacing } : {}) };
    },
    release(token: unknown): void {
      if (typeof token === 'string') tokens.delete(token);
    },
  };
}

export type StageReservations = ReturnType<typeof createStageReservations>;
