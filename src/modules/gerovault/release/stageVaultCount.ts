/**
 * The limited release's vault count (GV-37), as the pages use it. The count itself is the worker's
 * (`services/vaultInvites/stageReservations.ts`): it runs inside the invitation service's queue, so
 * two windows cannot both take the last place. A page only asks:
 *
 * - `stageVaultRoom`: whether a new vault fits now, for a screen to open or say why it cannot. It
 *   takes no place; the decision is made again in the worker.
 * - `withStageReservation`: takes a place for a vault this page is about to write (Create's save,
 *   the accept of a never-used candidate), writes it, then gives the place back (the stored vault
 *   holds it from then on). A place a closed tab never gives back lapses after a few minutes.
 * - Starting a setup and joining an invitation are counted by the worker inside those operations.
 *
 * A request names what it completes (`adding`: the vault id, its own setup's `setup:<id>`) and may
 * claim the vault it replaces (`replacing`: a change of owners by its start time, or a renewal), which
 * the worker checks against the stored record every time. A vault already stored takes no place. A worker that cannot be asked counts as `COUNT_UNKNOWN`, which refuses.
 * Uncapped networks ask nothing. Only the way in reads this; the way out never does.
 */
import { inviteClient } from '@/modules/gerovault/invites/inviteClient';
import type { ReplacementClaim, StageAnswer } from '@/services/vaultInvites/stageReservations';
import type { VaultNetwork } from '@/shared/gerovault';
import { releaseStage, releaseVaultCount, type ReleaseStage } from './releaseCaps';

export type { ReplacementClaim };

export type VaultCountCheck =
  | { readonly ok: true; readonly max: number | null; readonly held: number }
  | { readonly ok: false; readonly reason: 'STAGE_FULL'; readonly stage: ReleaseStage; readonly max: number; readonly held: number }
  | { readonly ok: false; readonly reason: 'COUNT_UNKNOWN'; readonly stage: ReleaseStage; readonly max: number };

export type VaultCountRefusal = Extract<VaultCountCheck, { ok: false }>;

export interface StageRoomRequest {
  /** What this request completes: a vault id, or its own setup's reservation (`setup:<setupId>`). */
  readonly adding?: readonly string[];
  /** The vault this new one replaces; the worker checks it against the stored record. */
  readonly replacing?: ReplacementClaim;
}

/** Whether a new vault fits on `network` now. A screen's test hands in its own. */
export type StageRoom = (network: VaultNetwork, request?: StageRoomRequest) => Promise<VaultCountCheck>;

/** Takes and gives back a place for a vault a page writes. A screen's test hands in its own. */
export interface StageReservation {
  reserve(network: VaultNetwork, request: StageRoomRequest): Promise<{ readonly check: VaultCountCheck; readonly token: string | null }>;
  release(token: string): Promise<void>;
}

function unknownCount(network: VaultNetwork): VaultCountCheck {
  const max = releaseVaultCount(network);
  const stage = releaseStage(network);
  return max === null || stage === null ? { ok: true, max: null, held: 0 } : { ok: false, reason: 'COUNT_UNKNOWN', stage, max };
}

function checkOf(network: VaultNetwork, answer: StageAnswer): VaultCountCheck {
  if (answer.ok) return answer;
  const stage = releaseStage(network);
  if (stage === null) return { ok: true, max: null, held: 0 };
  return { ...answer, stage } as VaultCountRefusal;
}

const request = (network: VaultNetwork, r: StageRoomRequest) => ({ network, ...(r.adding ? { adding: [...r.adding] } : {}), ...(r.replacing ? { replacing: r.replacing } : {}) });

export const stageVaultRoom: StageRoom = async (network, r = {}) => {
  if (releaseVaultCount(network) === null) return { ok: true, max: null, held: 0 };
  try {
    return checkOf(network, await inviteClient.stageCheck(request(network, r)));
  } catch {
    return unknownCount(network);
  }
};

/** The worker's reservations. */
export const workerStageReservation: StageReservation = {
  async reserve(network, r) {
    if (releaseVaultCount(network) === null) return { check: { ok: true, max: null, held: 0 }, token: null };
    try {
      const { answer, token } = await inviteClient.stageReserve(request(network, r));
      return { check: checkOf(network, answer), token };
    } catch {
      return { check: unknownCount(network), token: null };
    }
  },
  async release(token) {
    await inviteClient.stageRelease(token).catch(() => undefined);
  },
};

/**
 * `write` with a place taken for it: refused without writing when the stage is full or cannot be
 * counted; the place is given back once `write` settles, written or not.
 */
export async function withStageReservation<T>(
  network: VaultNetwork,
  r: StageRoomRequest,
  write: () => Promise<T>,
  reservation: StageReservation = workerStageReservation,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly check: VaultCountRefusal }> {
  const { check, token } = await reservation.reserve(network, r);
  if ('reason' in check) return { ok: false, check };
  try {
    return { ok: true, value: await write() };
  } finally {
    if (token) await reservation.release(token);
  }
}

/** What the chain showed of a vault: nothing at its address, no transaction. Absent: not read. */
export interface UseFacts {
  readonly funded?: boolean;
  readonly used?: boolean;
}

/** A vault the chain was read for and shows never used: a NEW vault for the count. Anything unread is a recovery. */
export function isNeverUsed(facts: UseFacts): boolean {
  return facts.funded === false && facts.used === false;
}

/** The i18n key of a refusal, for every screen that shows one. */
export function vaultCountRefusal(check: VaultCountCheck): string | null {
  if (!('reason' in check)) return null;
  return check.reason === 'STAGE_FULL' ? 'gerovault.release.countFull' : 'gerovault.release.countUnknown';
}
