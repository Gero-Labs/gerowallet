import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import type { ProposalRow } from '@/modules/gerovault/proposals/proposalModel';
import { assetsInOpenProposals } from './openProposalAssets';

const TX = 'ab'.repeat(32);
const TOKEN = `${'aa'.repeat(28)}534e454b`;
const NFT = `${'bb'.repeat(28)}4b6579`;
const utxo = (index: number, assets: Record<string, bigint>): Cardano.Utxo => [
  { txId: Cardano.TransactionId(TX), index, address: 'addr_test1x' as Cardano.PaymentAddress },
  { address: 'addr_test1x' as Cardano.PaymentAddress, value: { coins: 2_000_000n, assets: new Map(Object.entries(assets)) as Cardano.TokenMap } },
];
const row = (memo: string, inputs: number[], closed = false) => ({
  closed,
  view: { memo, proposalId: 'cd'.repeat(16), txId: 'ef'.repeat(32), inputs: inputs.map(index => ({ txId: TX, index })) },
}) as unknown as ProposalRow;

/** Labels are bidi-isolated (displayLabel): compared without the marks. */
const plain = (map: Map<string, string>) => new Map([...map].map(([k, v]) => [k, v.replace(/[⁦-⁩]/g, '')]));

describe('assetsInOpenProposals', () => {
  const utxos = [utxo(0, { [TOKEN]: 100n }), utxo(1, { [NFT]: 1n }), utxo(2, {})];

  it('names the open proposal that spends a coin holding the asset', () => {
    expect([...plain(assetsInOpenProposals([row('Q4 grants', [1])], utxos))]).toEqual([[NFT, 'Q4 grants']]);
  });

  it('ignores closed proposals and coins the vault no longer holds', () => {
    expect(assetsInOpenProposals([row('Old', [0], true), row('Gone', [7])], utxos).size).toBe(0);
  });

  it('keeps the first proposal when two spend the same asset', () => {
    expect(plain(assetsInOpenProposals([row('First', [0]), row('Second', [0])], utxos)).get(TOKEN)).toBe('First');
  });
});
