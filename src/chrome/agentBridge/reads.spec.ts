import { describe, expect, it } from 'vitest';
import { type AgentWalletSnapshot, newestFirst, READ_TOOLS } from './reads';

const wallet = (transactions: unknown[]): AgentWalletSnapshot => ({
  spendable: 0n, confirming: 0n, syncing: false, account: null, tokens: {}, programmableTokens: {}, transactions, paymentKeys: [],
  locked: { programmable: 0n, programmableOutsideStake: 0n, listed: 0n, dappStaked: 0n },
});

type TxView = { assets: unknown[]; assetsTruncated: boolean; message: string | null; messageTruncated: boolean };

function listed(tx: Record<string, unknown>): TxView {
  const outcome = READ_TOOLS['list_transactions'].run(wallet([{ tx_hash: '1'.repeat(64), tx_timestamp: 1_700_000_000, ada: 1n, ...tx }]), undefined);
  if ('code' in outcome) throw new Error(outcome.code);
  return (outcome.result as { transactions: TxView[] }).transactions[0];
}

const assets = (count: number) => Array.from({ length: count }, (_, index) => ({ unit: index.toString(16).padStart(64, 'a'), quantity: 10n }));
/** A CIP-20 message of `lines` full lines (64 characters each). */
const message = (lines: number) => ({ blob: { 674: { msg: Array.from({ length: lines }, () => 'm'.repeat(64)) } } });

describe('list_transactions', () => {
  it('says when a transaction moved more tokens than its entry lists', () => {
    const cut = listed({ assets: assets(51) });
    expect(cut.assets).toHaveLength(50);
    expect(cut.assetsTruncated).toBe(true);
    const whole = listed({ assets: [{ unit: 'lovelace', quantity: 5n }, ...assets(50)] });
    expect(whole.assets).toHaveLength(50);
    expect(whole.assetsTruncated).toBe(false);
  });

  it('says when a public message is cut', () => {
    const cut = listed({ auxiliaryData: message(40) });
    expect(cut.message).toHaveLength(2048);
    expect(cut.messageTruncated).toBe(true);
    const whole = listed({ auxiliaryData: message(2) });
    expect(whole.message?.length).toBeLessThan(2048);
    expect(whole.messageTruncated).toBe(false);
    expect(listed({})).toMatchObject({ message: null, messageTruncated: false });
  });
});

describe('newestFirst', () => {
  it('sorts newest first without changing the input', () => {
    const history = [{ tx_timestamp: 1 }, { tx_timestamp: 3 }, { tx_timestamp: 2 }];
    expect(newestFirst(history)).toEqual([{ tx_timestamp: 3 }, { tx_timestamp: 2 }, { tx_timestamp: 1 }]);
    expect(history[0]).toEqual({ tx_timestamp: 1 });
  });

  it('sorts the same array once and a replaced array again', () => {
    const history = [{ tx_timestamp: 1 }, { tx_timestamp: 2 }];
    const first = newestFirst(history);
    expect(newestFirst(history)).toBe(first);
    const replaced = [...history, { tx_timestamp: 5 }];
    expect(newestFirst(replaced)[0]).toEqual({ tx_timestamp: 5 });
  });
});
