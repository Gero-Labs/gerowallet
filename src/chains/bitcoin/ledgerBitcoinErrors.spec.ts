import { describe, expect, it } from 'vitest';
import { classifyBitcoinLedgerError, ledgerStatusCode } from './ledgerBitcoinErrors';

/** As @ledgerhq/errors' TransportStatusError carries it. */
const status = (code: number) => Object.assign(new Error(`Ledger device: UNKNOWN_ERROR (0x${code.toString(16)})`), { statusCode: code });

describe('Bitcoin Ledger errors', () => {
  it('reads the status word from statusCode, the message or a wrapped cause', () => {
    expect(ledgerStatusCode(status(0x6a82))).toBe(0x6a82);
    expect(ledgerStatusCode(new Error('Ledger device: UNKNOWN_ERROR (0x6A82)'))).toBe(0x6a82);
    expect(ledgerStatusCode(new Error('wrapped', { cause: status(0x6985) }))).toBe(0x6985);
    expect(ledgerStatusCode(new Error('No device selected.'))).toBeNull();
  });

  it('the regular Bitcoin app refusing a Testnet4 path asks for the Bitcoin Test app', () => {
    expect(classifyBitcoinLedgerError(status(0x6a82), 'Testnet')).toEqual({ kind: 'open-app', testnet: true });
    expect(classifyBitcoinLedgerError(status(0x6a82), 'Mainnet')).toEqual({ kind: 'open-app', testnet: false });
  });

  it.each([0x6e00, 0x6e01, 0x6d00, 0x6511, 0x6807, 0x650f])('0x%s (no or wrong app) asks to open the app', (code) => {
    expect(classifyBitcoinLedgerError(status(code), 'Mainnet').kind).toBe('open-app');
  });

  it('names a locked device, a rejection on the device, and keeps anything else by its code', () => {
    expect(classifyBitcoinLedgerError(status(0x5515), 'Mainnet').kind).toBe('locked');
    expect(classifyBitcoinLedgerError(status(0x6985), 'Testnet').kind).toBe('rejected');
    expect(classifyBitcoinLedgerError(status(0x6a80), 'Testnet')).toEqual({ kind: 'unknown', code: 0x6a80 });
    expect(classifyBitcoinLedgerError(new Error('No device selected.'), 'Testnet')).toEqual({ kind: 'unknown', code: null });
  });
});
