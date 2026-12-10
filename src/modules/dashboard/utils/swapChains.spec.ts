import { describe, expect, it } from 'vitest';
import type { StoredTransaction } from '@/models/transaction.types';
import { groupSwapChains } from '@/modules/dashboard/utils/swapChains';

// Mainnet addresses: Minswap's Forward Adapter order and a SundaeSwap V4 order (both
// scripts, the owner's stake part), and two plain key addresses.
const ADAPTER = 'addr1wy89d4r2fru4clh4zpwjxqq5992r47kd9yl9cnhcal5lmkqj79n85';
const SUNDAE_V4 = 'addr1zyr7ktasnkwavcpcwr8xlpxglpgxyjg4y9eamux80u0s0mr7ma82zsm3cr8wwdpqd88sktlgjx4944uj6qw8ynt4694qampjyz';
const WALLET = 'addr1q9ukrx3ajsrvhupjq2gtfc6pqlx4dtgvrzy5u7stsn0eyyamj5ecq9eyntm0g3ff7rc5ujtrrmdpxezw0z2pu66glh5s5rg2ff';
const BATCHER = 'addr1qxu0xgcxkzay97lz7m3xg9rjfvzfqpqxfxv0j9xa96mk62prtfmlmrv9mdgvrftqx8rf7qrqkk4h4wvyv9nlkhvgzkfqsf8y4t';

interface Spend { hash: string; index?: number; address: string; collateral?: boolean }

const tx = (hash: string, ts: number, inputs: Spend[], outputs: string[], extra: Partial<StoredTransaction> = {}): StoredTransaction =>
  ({
    id: hash,
    tx_hash: hash,
    tx_timestamp: ts,
    pending: false,
    ada: 0,
    assets: [],
    utxo: {
      inputs: inputs.map((input) => ({
        address: input.address,
        amount: [{ unit: 'lovelace', quantity: '2000000' }],
        tx_hash: input.hash,
        output_index: input.index ?? 0,
        collateral: input.collateral ?? false,
        reference: false,
      })),
      outputs: outputs.map((address, index) => ({
        address,
        amount: [{ unit: 'lovelace', quantity: '2000000' }],
        output_index: index,
      })),
    },
    ...extra,
  }) as unknown as StoredTransaction;

const kinds = (items: StoredTransaction[]) =>
  groupSwapChains(items).map((entry) => (entry.kind === 'tx' ? entry.item.id : entry.items.map((item) => item.id)));

describe('groupSwapChains', () => {
  // place (wallet -> adapter), forward (adapter -> SundaeSwap V4), fill (V4 -> wallet)
  const place = tx('a1', 100, [{ hash: 'w0', address: WALLET }], [ADAPTER, WALLET]);
  const forward = tx('b2', 200, [{ hash: 'a1', address: ADAPTER }, { hash: 'x9', address: BATCHER }], [SUNDAE_V4, BATCHER]);
  const fill = tx('c3', 300, [{ hash: 'b2', address: SUNDAE_V4 }, { hash: 'x8', address: BATCHER }], [WALLET, BATCHER]);

  it('groups placement, forward and fill of one order into one chain at the newest step', () => {
    const send = tx('z0', 400, [{ hash: 'w1', address: WALLET }], [BATCHER]);
    expect(kinds([send, fill, forward, place])).toEqual(['z0', ['c3', 'b2', 'a1']]);
  });

  it('links nothing through the wallet own change, only through a script output', () => {
    const next = tx('d4', 500, [{ hash: 'a1', index: 1, address: WALLET }], [ADAPTER, WALLET]);
    expect(kinds([next, place])).toEqual(['d4', 'a1']);
  });

  it('links nothing through collateral', () => {
    const viaCollateral = tx('e5', 500, [{ hash: 'b2', address: SUNDAE_V4, collateral: true }], [SUNDAE_V4]);
    expect(kinds([viaCollateral, forward])).toEqual(['e5', 'b2']);
  });

  it('keeps a pending step on its own', () => {
    const pendingFill = { ...fill, pending: true } as StoredTransaction;
    expect(kinds([pendingFill, forward])).toEqual(['c3', 'b2']);
  });

  it('draws in only the steps that are loaded', () => {
    expect(kinds([fill])).toEqual(['c3']);
    expect(kinds([fill, forward])).toEqual([['c3', 'b2']]);
  });
});
