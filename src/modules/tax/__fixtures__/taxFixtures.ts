/**
 * Made-up Nexus tax pages for the tests: shapes from the add-on's docs, invented addresses and
 * hashes (never a real wallet's).
 */
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';

export const VAULT_STAKE = `stake17${'x'.repeat(52)}`;
/** A made-up account's mainnet key stake address (`stake1u…`), from a 28-byte key hash of `byte`. */
export const accountStake = (byte: string): string =>
  Cardano.RewardAccount.fromCredential({ type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16(byte.repeat(28)) }, Cardano.NetworkId.Mainnet);
export const OTHER_STAKE = `stake17${'y'.repeat(52)}`;
export const hash = (n: number): string => n.toString(16).padStart(64, '0');
const HOSKY = `${'a0'.repeat(28)}484f534b59`;
const USDM = `${'c4'.repeat(28)}5553444d`;
/** A pool as yaci-store keeps it, and Nexus passes it on: its 28-byte hash in hex. */
export const POOL_HEX = '0f'.repeat(28);

export interface RawLeg {
  direction: 'in' | 'out';
  unit: string;
  ticker: string | null;
  decimals: number | null;
  quantityRaw: string;
  quantity: string;
  valueAda: string | null;
  valueFiat: string | null;
  priceQuality: string | null;
  priceTime: string | null;
}

export function adaLeg(direction: 'in' | 'out', lovelace: number, fiat: string | null): RawLeg {
  return {
    direction, unit: 'lovelace', ticker: 'ADA', decimals: 6, quantityRaw: String(lovelace), quantity: (lovelace / 1e6).toFixed(6),
    valueAda: (lovelace / 1e6).toFixed(6), valueFiat: fiat, priceQuality: fiat === null ? 'NO_PRICE' : 'ADA', priceTime: fiat === null ? null : '2025-04-08T09:00:00Z',
  };
}

export const hoskyLeg = (): RawLeg => ({
  direction: 'in', unit: HOSKY, ticker: 'HOSKY', decimals: 0, quantityRaw: '120000', quantity: '120000', valueAda: null, valueFiat: null, priceQuality: 'NO_PRICE', priceTime: null,
});

export const usdmLeg = (): RawLeg => ({
  direction: 'out', unit: USDM, ticker: 'USDM', decimals: 6, quantityRaw: '500000000', quantity: '500', valueAda: '694.2', valueFiat: '371.485', priceQuality: 'STALE_POOL_PRICE', priceTime: '2025-09-21T02:00:00Z',
});

export function event(n: number, type: string, legs: RawLeg[], extra: Record<string, unknown> = {}, unix = 1_744_100_000 + n * 86_400): Record<string, unknown> {
  const reward = type === 'REWARD';
  return {
    id: reward ? `reward:${VAULT_STAKE}:${550 + n}:member:${POOL_HEX}` : `${hash(n)}:${VAULT_STAKE}:main`,
    wallet: VAULT_STAKE,
    network: 'cardano-mainnet',
    txHash: reward ? null : hash(n),
    blockTime: new Date(unix * 1000).toISOString(),
    blockTimeUnix: unix,
    slot: 1000 + n,
    epoch: 550 + n,
    type,
    role: 'main',
    legs,
    trade: null,
    reward: reward ? { earnedEpoch: 550 + n, spendableEpoch: 552 + n, rewardType: 'member', poolId: POOL_HEX } : null,
    transfer: null,
    flags: [],
    classifierVersion: 2,
    ...extra,
  };
}

/**
 * The page with its own vault's events (`VAULT_STAKE`) given to `wallet`: a read only takes events of
 * the wallets it asked for, so a panel that reads a real address is answered as that address.
 */
export function ownedBy(data: unknown, wallet: string): unknown {
  if (typeof data !== 'object' || data === null || !Array.isArray((data as { events?: unknown }).events)) return data;
  const events = (data as { events: Record<string, unknown>[] }).events.map(e => (e['wallet'] === VAULT_STAKE ? { ...e, wallet } : e));
  return { ...(data as Record<string, unknown>), events };
}

export function page(events: Record<string, unknown>[], nextCursor: string | null = null, window = { from: '2025-04-06T00:00:00Z', toExclusive: '2026-04-06T00:00:00Z', timezone: 'Europe/London' }): Record<string, unknown> {
  return {
    events,
    nextCursor,
    currency: 'GBP',
    window,
    coverage: { counts: {}, excludes: [{ code: 'LIQUIDITY_NFT_LENDING', note: 'some server text' }] },
    classifierVersion: 2,
    computedAt: '2026-12-03T15:58:00Z',
  };
}
