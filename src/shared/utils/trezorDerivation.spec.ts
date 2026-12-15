// Issue 1495: which Cardano derivation a Trezor wallet is paired and signs with.
import { describe, expect, it } from 'vitest';
import * as PROTO from '@trezor/protobuf/lib/definitions';
import type { AccountXpub } from '@/shared/utils/walletAccount';
import {
  chooseTrezorDerivation,
  DEFAULT_TREZOR_DERIVATION,
  distinctTrezorDerivations,
  isTrezorDerivationType,
  LEGACY_TREZOR_DERIVATION,
  TREZOR_DERIVATION,
  trezorDerivationOf,
  type TrezorDerivationType,
} from './trezorDerivation';

const account = (accountIndex: number, publicKey: string): AccountXpub => ({ accountIndex, publicKey, keys: [] });
const entry = (derivationType: TrezorDerivationType, key: string) => ({ derivationType, accounts: [account(0, key), account(1, `${key}-1`)] });
const { ICARUS, ICARUS_TREZOR, LEDGER } = TREZOR_DERIVATION;

describe('the derivation types', () => {
  it('are the proto enum: LEDGER 0, ICARUS 1, ICARUS_TREZOR 2', () => {
    expect(TREZOR_DERIVATION).toEqual({
      LEDGER: PROTO.CardanoDerivationType.LEDGER,
      ICARUS: PROTO.CardanoDerivationType.ICARUS,
      ICARUS_TREZOR: PROTO.CardanoDerivationType.ICARUS_TREZOR,
    });
    expect([LEDGER, ICARUS, ICARUS_TREZOR]).toEqual([0, 1, 2]);
  });

  it('default to ICARUS for a new pairing and ICARUS_TREZOR for a wallet paired before', () => {
    expect(DEFAULT_TREZOR_DERIVATION).toBe(ICARUS);
    expect(LEGACY_TREZOR_DERIVATION).toBe(ICARUS_TREZOR);
  });

  it.each([[0, true], [1, true], [2, true], [3, false], [-1, false], ['1', false], [null, false], [undefined, false], [1.5, false]])(
    'isTrezorDerivationType(%j) is %s', (value, expected) => {
      expect(isTrezorDerivationType(value)).toBe(expected);
    });
});

describe('trezorDerivationOf', () => {
  it('reads a stored type', () => {
    expect(trezorDerivationOf({ trezorDerivationType: ICARUS })).toBe(ICARUS);
    expect(trezorDerivationOf({ trezorDerivationType: LEDGER })).toBe(LEDGER);
  });

  it('reads a wallet without one as ICARUS_TREZOR, what it was paired with', () => {
    expect(trezorDerivationOf({})).toBe(ICARUS_TREZOR);
    expect(trezorDerivationOf(null)).toBe(ICARUS_TREZOR);
    expect(trezorDerivationOf(undefined)).toBe(ICARUS_TREZOR);
  });

  it.each([[3], ['1'], [-1], [{}]])('refuses a stored %j instead of guessing', (stored) => {
    expect(() => trezorDerivationOf({ trezorDerivationType: stored })).toThrow(/unknown derivation type/);
  });
});

describe('distinctTrezorDerivations', () => {
  it('keeps one entry per account-0 key, the first in probe order (12 or 18-word seed)', () => {
    const distinct = distinctTrezorDerivations([entry(LEDGER, 'c'), entry(ICARUS_TREZOR, 'a'), entry(ICARUS, 'a')]);
    expect(distinct.map((e) => e.derivationType)).toEqual([ICARUS, LEDGER]);
  });

  it('keeps all three when they differ (24-word seed)', () => {
    const distinct = distinctTrezorDerivations([entry(ICARUS, 'a'), entry(ICARUS_TREZOR, 'b'), entry(LEDGER, 'c')]);
    expect(distinct.map((e) => e.derivationType)).toEqual([ICARUS, ICARUS_TREZOR, LEDGER]);
  });

  it('drops an entry without account 0', () => {
    expect(distinctTrezorDerivations([{ derivationType: ICARUS, accounts: [account(1, 'x')] }])).toEqual([]);
  });
});

describe('chooseTrezorDerivation', () => {
  it('pairs the only wallet there is', () => {
    expect(chooseTrezorDerivation([{ derivationType: ICARUS_TREZOR, activity: 'unknown' }])).toEqual({ kind: 'pick', derivationType: ICARUS_TREZOR });
  });

  it('pairs the one wallet with history', () => {
    expect(chooseTrezorDerivation([
      { derivationType: ICARUS, activity: 'unused' },
      { derivationType: ICARUS_TREZOR, activity: 'used' },
      { derivationType: LEDGER, activity: 'unused' },
    ])).toEqual({ kind: 'pick', derivationType: ICARUS_TREZOR });
  });

  it('asks among the wallets with history when more than one has some', () => {
    expect(chooseTrezorDerivation([
      { derivationType: ICARUS, activity: 'used' },
      { derivationType: ICARUS_TREZOR, activity: 'unused' },
      { derivationType: LEDGER, activity: 'used' },
    ])).toEqual({ kind: 'ask', options: [ICARUS, LEDGER] });
  });

  it('asks among all when one could not be checked: it may be the used one', () => {
    expect(chooseTrezorDerivation([
      { derivationType: ICARUS, activity: 'used' },
      { derivationType: ICARUS_TREZOR, activity: 'unknown' },
    ])).toEqual({ kind: 'ask', options: [ICARUS, ICARUS_TREZOR] });
  });

  it('pairs ICARUS, Suite\'s default, when none has history', () => {
    expect(chooseTrezorDerivation([
      { derivationType: ICARUS_TREZOR, activity: 'unused' },
      { derivationType: ICARUS, activity: 'unused' },
      { derivationType: LEDGER, activity: 'unused' },
    ])).toEqual({ kind: 'pick', derivationType: ICARUS });
  });

  it('refuses an empty list', () => {
    expect(() => chooseTrezorDerivation([])).toThrow();
  });
});
