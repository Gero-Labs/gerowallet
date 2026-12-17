/**
 * Last-known values a page shows the moment it opens, replaced as soon as the server answers:
 * a wallet's value history, its P&L, the prices of the tokens it holds. Without them the chart,
 * the P&L and the portfolio value waited for the network while the holdings table drew at once.
 *
 * Kept in the extension's own localStorage (like the wallet list values, walletValues.ts), never
 * in chrome.storage.local, which content scripts can read. Each kind keeps at most MAX_ENTRIES
 * keys, newest first, and nothing older than LAST_KNOWN_MAX_AGE_MS is shown. A value that fails
 * its kind's shape check reads as absent.
 */

const PREFIX = 'gero.lastKnown.';
const VERSION = 'v1';
/** Older than this, a value is not shown: the page waits for the server as before. */
export const LAST_KNOWN_MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_ENTRIES = 12;

export type LastKnownKind = 'walletHistory' | 'walletPnl' | 'heldPrices' | 'solanaTokenInfo';

interface Entry {
  at: number;
  value: unknown;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const storageKey = (kind: LastKnownKind) => `${PREFIX}${kind}.${VERSION}`;

function readAll(kind: LastKnownKind): Record<string, Entry> {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(storageKey(kind)) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, Entry> : {};
  } catch {
    return {};
  }
}

/** The value stored for `key`, or null when absent, too old or not of the expected shape. */
export function readLastKnown<T>(
  kind: LastKnownKind,
  key: string,
  isValid: (value: unknown) => value is T,
  now: number = Date.now(),
): T | null {
  const entry = readAll(kind)[key];
  if (!entry || typeof entry.at !== 'number' || now - entry.at > LAST_KNOWN_MAX_AGE_MS || entry.at > now + 60_000) {
    return null;
  }
  return isValid(entry.value) ? entry.value : null;
}

export function writeLastKnown(kind: LastKnownKind, key: string, value: unknown, now: number = Date.now()): void {
  try {
    const kept = Object.entries(readAll(kind))
      .filter(([k, entry]) => k !== key && typeof entry?.at === 'number' && now - entry.at <= LAST_KNOWN_MAX_AGE_MS)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_ENTRIES - 1);
    storage()?.setItem(storageKey(kind), JSON.stringify(Object.fromEntries([[key, { at: now, value }], ...kept])));
  } catch {
    // A full or blocked storage only costs the instant values.
  }
}

/** [timestamp_ms, value][] with finite numbers only. */
export function isPointSeries(value: unknown): value is [number, number][] {
  return Array.isArray(value) && value.every(p => Array.isArray(p) && p.length === 2
    && Number.isFinite(p[0]) && Number.isFinite(p[1]));
}
