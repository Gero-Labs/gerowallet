// Quiet reads after a new block against a provider that sometimes answers an older state: the
// balance and the history on screen must not go back and forth with it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, nextTick, ref, type Ref } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK } from './context';
import { historyEntries, mockReader, type MockReader } from './__fixtures__/vaultFixtures';
import { HISTORY_PAGE_SIZE, SHRINK_CONFIRM_MS, TIP_RECHECK_MS, TIP_SETTLE_MS, useVaultChain, type VaultChainTarget } from './useVaultChain';

const ADDRESS = 'addr_test1vault';
const OTHER = 'addr_test1other';

/** A UTxO by number: the composable tells them apart by transaction id and index only. */
function utxo(n: number, coins: bigint): Cardano.Utxo {
  const address = ADDRESS as Cardano.PaymentAddress;
  return [{ txId: n.toString(16).padStart(64, '0') as Cardano.TransactionId, index: 0, address }, { address, value: { coins } }];
}

const deposit = utxo(1, 5_000_000n);
const second = utxo(2, 7_000_000n);
const change = utxo(3, 1_000_000n);

let wrapper: VueWrapper | undefined;
let tip: Ref<string>;
let target: Ref<VaultChainTarget | undefined>;
let reader: MockReader;

/** The composable in a component, over a reader whose answers the test sets, after its first load. */
async function start(first: { utxos?: Cardano.Utxo[]; history?: VaultHistoryEntry[] } = {}): Promise<ReturnType<typeof useVaultChain>> {
  reader = mockReader({ utxos: first.utxos ?? [], history: first.history ?? [] });
  tip = ref('block-1');
  target = ref<VaultChainTarget | undefined>({ network: 'preprod', address: ADDRESS });
  let chain: ReturnType<typeof useVaultChain> | undefined;
  wrapper = mount(defineComponent({
    setup() {
      chain = useVaultChain(target);
      return () => null;
    },
  }), {
    global: {
      provide: {
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        [GEROVAULT_CHAIN_TICK as symbol]: () => tip.value,
      },
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  if (!chain) throw new Error('not mounted');
  return chain;
}

let blocks = 1;
async function newBlock(): Promise<void> {
  blocks += 1;
  tip.value = `block-${blocks}`;
  await nextTick();
}

const answers = (rows: Cardano.Utxo[]) => reader.utxos.mockResolvedValue(rows);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const lovelace = (chain: ReturnType<typeof useVaultChain>) => chain.balance.value?.lovelace;

beforeEach(() => {
  vi.useFakeTimers();
  blocks = 1;
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.useRealTimers();
});

describe('the balance against a provider that answers an older state now and then', () => {
  it('keeps the funded balance while old and new answers alternate', async () => {
    const chain = await start();
    const seen: (bigint | undefined)[] = [];
    const note = () => seen.push(lovelace(chain));

    // The deposit is there at the first read after its block.
    await newBlock();
    answers([deposit]);
    await wait(TIP_SETTLE_MS);
    note();
    // The second read lands on a server that has not caught up, the confirming one on one that has.
    answers([]);
    await wait(TIP_RECHECK_MS - TIP_SETTLE_MS);
    note();
    answers([deposit]);
    await wait(SHRINK_CONFIRM_MS);
    note();
    // And the same over the next block: old, new, old, new.
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    note();
    answers([deposit]);
    await wait(SHRINK_CONFIRM_MS);
    note();
    answers([]);
    await wait(TIP_RECHECK_MS - TIP_SETTLE_MS - SHRINK_CONFIRM_MS);
    note();
    answers([deposit]);
    await wait(SHRINK_CONFIRM_MS);
    note();

    expect(seen).toEqual(Array(7).fill(5_000_000n));
    expect(chain.utxos.value).toEqual([deposit]);
    expect(chain.balanceState.value).toBe('ready');
  });

  it('applies a spend that empties the vault once a second read confirms it', async () => {
    const chain = await start({ utxos: [deposit, second] });
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    expect(lovelace(chain)).toBe(12_000_000n);
    expect(reader.utxos).toHaveBeenCalledTimes(2);

    await wait(SHRINK_CONFIRM_MS - 1);
    expect(reader.utxos).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(reader.utxos).toHaveBeenCalledTimes(3);
    expect(lovelace(chain)).toBe(0n);
    expect(chain.utxos.value).toEqual([]);
  });

  it('applies the smaller set when the confirming read is missing the same UTxOs and more', async () => {
    const chain = await start({ utxos: [deposit, second] });
    await newBlock();
    answers([deposit]);
    await wait(TIP_SETTLE_MS);
    expect(lovelace(chain)).toBe(12_000_000n);
    answers([]);
    await wait(SHRINK_CONFIRM_MS);
    expect(lovelace(chain)).toBe(0n);
  });

  it('asks once more when the confirming read is missing other UTxOs than the first', async () => {
    const chain = await start({ utxos: [deposit, second] });
    await newBlock();
    answers([deposit]);
    await wait(TIP_SETTLE_MS);
    answers([second]);
    await wait(SHRINK_CONFIRM_MS);
    expect(lovelace(chain)).toBe(12_000_000n);
    await wait(SHRINK_CONFIRM_MS);
    expect(lovelace(chain)).toBe(7_000_000n);
  });

  it('applies a spend with change at once', async () => {
    const chain = await start({ utxos: [deposit, second] });
    await newBlock();
    answers([change]);
    await wait(TIP_SETTLE_MS);
    expect(lovelace(chain)).toBe(1_000_000n);
    expect(chain.utxos.value).toEqual([change]);
    // Nothing is waiting to be confirmed.
    await wait(SHRINK_CONFIRM_MS);
    expect(reader.utxos).toHaveBeenCalledTimes(2);
  });

  it('applies a deposit at once', async () => {
    const chain = await start({ utxos: [deposit] });
    await newBlock();
    answers([deposit, second]);
    await wait(TIP_SETTLE_MS);
    expect(lovelace(chain)).toBe(12_000_000n);
    await wait(SHRINK_CONFIRM_MS);
    expect(reader.utxos).toHaveBeenCalledTimes(2);
  });

  it('believes a read the page asked for itself, whatever it lacks', async () => {
    const chain = await start({ utxos: [deposit] });
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    expect(lovelace(chain)).toBe(5_000_000n);
    await chain.refresh();
    expect(lovelace(chain)).toBe(0n);
    // The confirming read was dropped with it.
    await wait(SHRINK_CONFIRM_MS);
    expect(reader.utxos).toHaveBeenCalledTimes(3);
  });

  it('does not confirm across a new block: each block needs its own two reads', async () => {
    const chain = await start({ utxos: [deposit] });
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    await wait(SHRINK_CONFIRM_MS - 1000);
    await newBlock();
    await wait(1000);
    // The confirming read of the block before did not run.
    expect(reader.utxos).toHaveBeenCalledTimes(2);
    await wait(TIP_SETTLE_MS - 1000);
    expect(reader.utxos).toHaveBeenCalledTimes(3);
    expect(lovelace(chain)).toBe(5_000_000n);
    await wait(SHRINK_CONFIRM_MS);
    expect(lovelace(chain)).toBe(0n);
  });

  it('keeps what is shown when the confirming read fails', async () => {
    const chain = await start({ utxos: [deposit] });
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    reader.utxos.mockRejectedValue(new Error('offline'));
    await wait(SHRINK_CONFIRM_MS);
    expect(lovelace(chain)).toBe(5_000_000n);
    expect(chain.balanceState.value).toBe('ready');
  });
});

describe('the timers', () => {
  it('drops the confirming read when the vault changes', async () => {
    const chain = await start({ utxos: [deposit] });
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    answers([utxo(9, 2_000_000n)]);
    target.value = { network: 'preprod', address: OTHER };
    await wait(0);
    expect(reader.utxos).toHaveBeenCalledTimes(3);
    expect(lovelace(chain)).toBe(2_000_000n);
    await wait(SHRINK_CONFIRM_MS);
    expect(reader.utxos).toHaveBeenCalledTimes(3);
  });

  it('leaves no timer behind when the page goes away', async () => {
    await start({ utxos: [deposit] });
    await newBlock();
    answers([]);
    await wait(TIP_SETTLE_MS);
    // The recheck and the confirming read are both waiting.
    expect(vi.getTimerCount()).toBe(2);
    wrapper?.unmount();
    wrapper = undefined;
    expect(vi.getTimerCount()).toBe(0);
    await wait(TIP_RECHECK_MS);
    expect(reader.utxos).toHaveBeenCalledTimes(2);
  });

  it('never has two reads running: a read that starts takes the confirming read\'s place', async () => {
    const chain = await start({ utxos: [deposit] });
    await newBlock();
    answers([]);
    // The read after the block answers late, so its confirming read would fall after the recheck.
    let release: (rows: Cardano.Utxo[]) => void = () => undefined;
    reader.utxos.mockImplementationOnce(() => new Promise<Cardano.Utxo[]>(resolve => { release = resolve; }));
    await wait(TIP_SETTLE_MS);
    await wait(TIP_RECHECK_MS - TIP_SETTLE_MS - 1000);
    release([]);
    await wait(1000);
    // The recheck ran in its place, and confirmed.
    expect(reader.utxos).toHaveBeenCalledTimes(3);
    expect(lovelace(chain)).toBe(0n);
    await wait(SHRINK_CONFIRM_MS);
    expect(reader.utxos).toHaveBeenCalledTimes(3);
  });
});

describe('the history against an older answer', () => {
  const hashes = (chain: ReturnType<typeof useVaultChain>) => chain.history.value.map(h => h.txHash);
  const historyAnswers = (rows: VaultHistoryEntry[]) => reader.history.mockImplementation(async (_address, read) => {
    read?.onPage?.(rows.length);
    return rows;
  });

  it('keeps the entries shown when a quiet first page lacks some and has nothing new', async () => {
    const three = historyEntries(3);
    const chain = await start({ history: three });
    await newBlock();
    historyAnswers(three.slice(1));
    await wait(TIP_SETTLE_MS);
    expect(hashes(chain)).toEqual(three.map(h => h.txHash));
    historyAnswers([]);
    await wait(TIP_RECHECK_MS - TIP_SETTLE_MS);
    expect(hashes(chain)).toEqual(three.map(h => h.txHash));
    expect(chain.historyState.value).toBe('ready');
  });

  it('keeps a full first page, and its paging, when the older one brings back an entry from the second page', async () => {
    // 21 transactions, newest first: the page on screen is the first 20, the older answer is the 20 before the newest.
    const all = historyEntries(HISTORY_PAGE_SIZE + 1);
    const chain = await start();
    historyAnswers(all.slice(0, HISTORY_PAGE_SIZE));
    await chain.refresh();
    expect(chain.historyMore.value).toBe(true);
    await newBlock();
    historyAnswers(all.slice(1));
    await wait(TIP_SETTLE_MS);
    expect(hashes(chain)).toEqual(all.slice(0, HISTORY_PAGE_SIZE).map(h => h.txHash));
    expect(chain.historyMore.value).toBe(true);
  });

  it('shows a new transaction at once, also when it pushes the oldest off the page', async () => {
    const all = historyEntries(HISTORY_PAGE_SIZE + 1);
    const chain = await start();
    historyAnswers(all.slice(1));
    await chain.refresh();
    await newBlock();
    historyAnswers(all.slice(0, HISTORY_PAGE_SIZE));
    await wait(TIP_SETTLE_MS);
    expect(hashes(chain)).toEqual(all.slice(0, HISTORY_PAGE_SIZE).map(h => h.txHash));
  });

  it('believes a read the page asked for itself', async () => {
    const three = historyEntries(3);
    const chain = await start({ history: three });
    historyAnswers(three.slice(1));
    await chain.refresh();
    expect(hashes(chain)).toEqual(three.slice(1).map(h => h.txHash));
  });
});
