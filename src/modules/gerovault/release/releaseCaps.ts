/**
 * The limited release of native vaults (GV-37): the stage of each network and what it limits.
 *
 * Reviewed release constants, NOT env config, at the same bar as the other protocol constants. The
 * stages (Decided 27 Nov 2026) set how many vaults a device takes part in (`STAGE_VAULT_COUNT`).
 * Mainnet opens to every user at stage 1 (decided 7 Dec 2026; there is no team-only stage, because
 * the flag service cannot target one client). Mainnet takes new funds only while its release flag
 * is on (the release gate, beside this file).
 *
 * A dollar cap per vault can be set by network (`VAULT_DEPOSIT_CAP_USD`). None is set: deposits are
 * not limited by amount (decided 8 Dec 2026, after a $1,000 / $10,000 / $100,000 plan per stage).
 * The rest of this note describes how a cap binds when one is set.
 *
 * What is held to it: the wallet's own Send (dashboard and side panel, `useDepositGuard.ts`; a new
 * vault is funded through that Send too), and what a vault pays into another vault of this wallet:
 * a vault Send, a payout list, a close-out and a migration (`vaultSpendCap.ts`).
 *
 * Values are at this wallet's own prices: ADA at the ADA/USD price the wallet shows. Tokens are
 * allowed, warned about and not counted (the wallet has no USD price for them). Without an ADA
 * price a capped vault's value is unknown, and a deposit is refused until it is known.
 *
 * The cap is an exposure limit that binds honest Gero builds, not a security control: anyone can
 * still send funds to a vault's address, and spending from a vault is never capped. Pure.
 */
import type { VaultNetwork } from '@/shared/gerovault';

export type ReleaseStage = 0 | 1 | 2;

export const VAULT_RELEASE_STAGE: Readonly<Record<VaultNetwork, ReleaseStage | null>> = Object.freeze({
  mainnet: 1,
  preprod: null,
  preview: null,
});

/** The most Gero builds put into one vault on each network, in US dollars; null: no cap. None is set. */
export const VAULT_DEPOSIT_CAP_USD: Readonly<Record<VaultNetwork, number | null>> = Object.freeze({
  mainnet: null,
  preprod: null,
  preview: null,
});

/**
 * The most vaults each stage allows on its network (Decided 27 Nov 2026): 5, 50 and 250. A device
 * holds it to the vaults it can see (`stageVaultCount.ts`); a count across every device belongs to
 * the relay.
 */
export const STAGE_VAULT_COUNT: Readonly<Record<ReleaseStage, number>> = Object.freeze({ 0: 5, 1: 50, 2: 250 });

/** The network's stage, or null when it has none (no vault count). */
export function releaseStage(network: VaultNetwork): ReleaseStage | null {
  return VAULT_RELEASE_STAGE[network] ?? null;
}

/** The network's cap per vault in US dollars, or null when it is uncapped. */
export function releaseCapUsd(network: VaultNetwork): number | null {
  return VAULT_DEPOSIT_CAP_USD[network] ?? null;
}

/** The network's vault count, or null when it is uncapped. */
export function releaseVaultCount(network: VaultNetwork): number | null {
  const stage = releaseStage(network);
  return stage === null ? null : STAGE_VAULT_COUNT[stage];
}

/** What a vault holds, or what a send adds to it: ADA, and how many kinds of token. */
export interface VaultHolding {
  readonly lovelace: bigint;
  readonly assets: number;
}

export type CapCheck =
  | { readonly ok: true; readonly capUsd: number | null; readonly unpricedAssets: number }
  | {
    readonly ok: false;
    readonly reason: 'OVER_CAP';
    readonly capUsd: number;
    readonly heldUsd: number;
    readonly afterUsd: number;
    /** How much more fits, never negative. */
    readonly roomUsd: number;
    readonly unpricedAssets: number;
  }
  | { readonly ok: false; readonly reason: 'VALUE_UNKNOWN'; readonly capUsd: number };

/** Lovelace in US dollars at `adaUsd`. */
export function lovelaceUsd(lovelace: bigint, adaUsd: number): number {
  return (Number(lovelace) / 1_000_000) * adaUsd;
}

/**
 * Whether adding `adding` to a vault that holds `held` stays within its network's cap. `held` is
 * null when the vault could not be read; `adaUsd` null when ADA has no price here: either makes
 * a capped vault's value unknown.
 */
export function checkVaultCap(network: VaultNetwork, held: VaultHolding | null, adding: VaultHolding, adaUsd: number | null): CapCheck {
  return checkCap(releaseCapUsd(network), held, adding, adaUsd);
}

/** The same check against `capUsd` (null: no cap). */
export function checkCap(capUsd: number | null, held: VaultHolding | null, adding: VaultHolding, adaUsd: number | null): CapCheck {
  const unpricedAssets = adding.assets;
  if (capUsd === null) return { ok: true, capUsd: null, unpricedAssets };
  if (!held || adaUsd === null || !Number.isFinite(adaUsd) || adaUsd <= 0) return { ok: false, reason: 'VALUE_UNKNOWN', capUsd };
  const heldUsd = lovelaceUsd(held.lovelace, adaUsd);
  const afterUsd = lovelaceUsd(held.lovelace + adding.lovelace, adaUsd);
  if (afterUsd <= capUsd) return { ok: true, capUsd, unpricedAssets };
  return { ok: false, reason: 'OVER_CAP', capUsd, heldUsd, afterUsd, roomUsd: Math.max(0, capUsd - heldUsd), unpricedAssets };
}

/** "$1,240": whole dollars, as the cap notes write them. */
export function usdText(usd: number): string {
  return `$${Math.floor(usd).toLocaleString('en-US')}`;
}
