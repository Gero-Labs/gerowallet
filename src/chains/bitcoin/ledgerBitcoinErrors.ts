/**
 * What a Bitcoin Ledger failure means for the user, by the device's status word.
 *
 * hw-app-btc throws the device's status as is ("Ledger device: UNKNOWN_ERROR
 * (0x6a82)"), which tells nobody what to do. The commonest cause is the wrong
 * app: a Testnet4 wallet needs the separate "Bitcoin Test" app, and the
 * regular Bitcoin app refuses testnet paths with 0x6a82.
 */

export type BitcoinLedgerFailure =
  | { kind: 'open-app'; testnet: boolean }
  | { kind: 'locked' }
  | { kind: 'rejected' }
  | { kind: 'unknown'; code: number | null };

/** Wrong or no app open: the app refuses the path or the instruction, or the dashboard answers. */
const WRONG_APP = new Set([0x6a82, 0x6e00, 0x6e01, 0x6d00, 0x6511, 0x6807, 0x650f]);
const LOCKED = new Set([0x5515, 0x6b0c]);
const REJECTED = new Set([0x6985]);

/** The device's status word behind an error, from the SDK's `statusCode` or its message. */
export function ledgerStatusCode(error: unknown): number | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    const candidate = current as { statusCode?: unknown; message?: unknown; cause?: unknown; innerError?: unknown };
    if (typeof candidate.statusCode === 'number') return candidate.statusCode;
    if (typeof candidate.message === 'string') {
      const match = /\(0x([\da-f]{4})\)/i.exec(candidate.message);
      if (match) return parseInt(match[1], 16);
    }
    current = candidate.innerError ?? candidate.cause;
  }
  return null;
}

export function classifyBitcoinLedgerError(error: unknown, network: string): BitcoinLedgerFailure {
  const code = ledgerStatusCode(error);
  if (code !== null && WRONG_APP.has(code)) return { kind: 'open-app', testnet: network.toLowerCase() !== 'mainnet' };
  if (code !== null && LOCKED.has(code)) return { kind: 'locked' };
  if (code !== null && REJECTED.has(code)) return { kind: 'rejected' };
  return { kind: 'unknown', code };
}
