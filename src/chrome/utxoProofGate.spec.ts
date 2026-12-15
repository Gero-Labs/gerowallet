import { describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import {
  UtxoProofGate,
  NO_UNCONFIRMED_FUNDS,
  outputDigest,
  proofRetryDelayMs,
  summarizeUnconfirmed,
  unconfirmedFundsOf,
  type ProofStore,
} from './utxoProofGate';

const keyCred = (c: string) => ({ type: Cardano.CredentialType.KeyHash, hash: c.repeat(56) as Cardano.Credential['hash'] });
const base = (pay: string, stake: string) =>
  Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Testnet, keyCred(pay), keyCred(stake)).toAddress().toBech32();
const OWN = base('a', 'b');
const OTHER = base('c', 'd');
const TOKEN = `${'a'.repeat(56)}474552` as Cardano.AssetId;
const EXTRA = `${'e'.repeat(56)}4558` as Cardano.AssetId;

/** Real transaction CBOR paying 10 ADA and 7 TOKEN to OWN (output 0) and 2 ADA to OTHER (output 1). */
function creatingTx(seed = '1') {
  const core = {
    id: '0'.repeat(64),
    body: {
      inputs: [{ txId: seed.repeat(64), index: 0 }],
      outputs: [
        { address: OWN, value: { coins: 10_000_000n, assets: new Map([[TOKEN, 7n]]) } },
        { address: OTHER, value: { coins: 2_000_000n } },
      ],
      fee: 200_000n,
    },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { cbor: tx.toCbor(), hash: String(tx.getId()) };
}

function utxo(txId: string, index: number, coins: bigint, assets?: [Cardano.AssetId, bigint][]): Cardano.Utxo {
  return [
    { txId: txId as Cardano.TransactionId, index, address: OWN as Cardano.PaymentAddress },
    { address: OWN as Cardano.PaymentAddress, value: { coins, ...(assets ? { assets: new Map(assets) } : {}) } },
  ];
}

function sourceOf(txs: { cbor: string; hash: string }[]): TxCborSource {
  return vi.fn(async (hashes: string[]) => {
    const found = new Map<string, string>();
    for (const tx of txs) if (hashes.includes(tx.hash)) found.set(tx.hash, tx.cbor);
    return found;
  });
}

function memoryStore(initial: string[] = []): ProofStore & { entries: string[] } {
  const store = {
    entries: [...initial],
    load: async () => [...store.entries],
    save: async (entries: string[]) => { store.entries = [...entries]; },
  };
  return store;
}

const refs = (list: Cardano.Utxo[]) => list.map(([txIn]) => `${txIn.txId}#${txIn.index}`);

describe('UtxoProofGate', () => {
  it('proves an output its creating transaction really has, and remembers it', async () => {
    const tx = creatingTx();
    const store = memoryStore();
    const gate = new UtxoProofGate({ sources: () => [sourceOf([tx])], store });
    const real = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]]);

    expect(gate.partition([real])).toEqual({ proven: [], confirming: [real], refused: [] });
    expect(await gate.prove([real])).toBe(true);
    expect(gate.partition([real])).toEqual({ proven: [real], confirming: [], refused: [] });
    expect(store.entries).toEqual([`${tx.hash}#0|${outputDigest(real[1])}`]);
  });

  // No proof is not a refusal: the funds stay in the wallet, marked as being confirmed.
  it('keeps an output no source can prove confirming, never refused', async () => {
    const gate = new UtxoProofGate({ sources: () => [sourceOf([])], store: memoryStore() });
    const madeUp = utxo('f'.repeat(64), 0, 500_000_000n);
    expect(await gate.prove([madeUp])).toBe(false);
    expect(gate.partition([madeUp])).toEqual({ proven: [], confirming: [madeUp], refused: [] });
    expect(gate.unproven([madeUp])).toEqual([madeUp]);
  });

  it('refuses a real transaction id reported with an inflated value', async () => {
    const tx = creatingTx();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gate = new UtxoProofGate({ sources: () => [sourceOf([tx])], store: memoryStore() });
    const inflated = utxo(tx.hash, 0, 900_000_000n, [[TOKEN, 7n]]);
    // Nothing is proven; true because what is spendable changed and has to be published again.
    expect(await gate.prove([inflated])).toBe(true);
    expect(gate.partition([inflated])).toEqual({ proven: [], confirming: [], refused: [inflated] });
    expect(gate.isContradicted(inflated)).toBe(true);
    expect(gate.unproven([inflated])).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('refuses a real output reported with an extra token', async () => {
    const tx = creatingTx();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gate = new UtxoProofGate({ sources: () => [sourceOf([tx])], store: memoryStore() });
    const extra = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n], [EXTRA, 1n]]);
    expect(await gate.prove([extra])).toBe(true);
    expect(gate.partition([extra]).refused).toEqual([extra]);
    warn.mockRestore();
  });

  it('a refusal covers the exact report: the true value under the same output is proven', async () => {
    const tx = creatingTx();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gate = new UtxoProofGate({ sources: () => [sourceOf([tx])], store: memoryStore() });
    const inflated = utxo(tx.hash, 0, 900_000_000n, [[TOKEN, 7n]]);
    const real = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    await gate.prove([inflated]);
    expect(gate.partition([real]).confirming).toEqual([real]);
    expect(await gate.prove([real])).toBe(true);
    expect(gate.partition([real, inflated])).toEqual({ proven: [real], confirming: [], refused: [inflated] });
    warn.mockRestore();
  });

  it('keeps an index past the transaction outputs confirming', async () => {
    const tx = creatingTx();
    const gate = new UtxoProofGate({ sources: () => [sourceOf([tx])], store: memoryStore() });
    const pastEnd = utxo(tx.hash, 5, 10_000_000n);
    expect(await gate.prove([pastEnd])).toBe(false);
    expect(gate.partition([pastEnd]).confirming).toEqual([pastEnd]);
  });

  it('keeps outputs confirming while the backend cannot answer, and proves them once it does', async () => {
    const tx = creatingTx();
    let down = true;
    const backend: TxCborSource = async (hashes) => {
      if (down) throw new Error('gero-backend transactions/cbor answered 503');
      return sourceOf([tx])(hashes);
    };
    const gate = new UtxoProofGate({ sources: () => [backend], store: memoryStore() });
    const real = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    expect(await gate.prove([real])).toBe(false);
    expect(gate.partition([real])).toEqual({ proven: [], confirming: [real], refused: [] });
    down = false;
    expect(await gate.prove([real])).toBe(true);
    expect(gate.partition([real]).proven).toEqual([real]);
  });

  it('proves from the wallet records before asking gero-backend', async () => {
    const tx = creatingTx();
    const own = sourceOf([tx]);
    const backend = vi.fn(async () => new Map<string, string>());
    const gate = new UtxoProofGate({ sources: () => [own, backend], store: memoryStore() });
    expect(await gate.prove([utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]])])).toBe(true);
    expect(backend).not.toHaveBeenCalled();
  });

  it('a remembered proof covers the same report after a restart, not a changed one', async () => {
    const tx = creatingTx();
    const real = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    const store = memoryStore([`${tx.hash}#0|${outputDigest(real[1])}`]);
    const source = vi.fn(async () => new Map<string, string>());
    const gate = new UtxoProofGate({ sources: () => [source], store });
    await gate.ready();
    const changed = utxo(tx.hash, 0, 50_000_000n, [[TOKEN, 7n]]);
    const { proven, confirming } = gate.partition([real, changed]);
    expect(proven).toEqual([real]);
    expect(confirming).toEqual([changed]);
  });

  it('a report that hydrated from the page broadcast (plain-object tokens) still matches its digest', () => {
    const real = utxo('1'.repeat(64), 0, 10_000_000n, [[TOKEN, 7n]]);
    const broadcast = JSON.parse(JSON.stringify(real[1], (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v));
    expect(outputDigest(broadcast)).toBe(outputDigest(real[1]));
  });

  it('starts empty when the remembered proofs cannot be read', async () => {
    const gate = new UtxoProofGate({
      sources: () => [],
      store: { load: async () => { throw new Error('IndexedDB closed'); }, save: async () => {} },
    });
    await gate.ready();
    const real = utxo('1'.repeat(64), 0, 1n);
    expect(gate.partition([real]).confirming).toEqual([real]);
  });

  it('forgets proofs of outputs that left the set', async () => {
    const a = creatingTx('1');
    const b = creatingTx('2');
    const store = memoryStore();
    const gate = new UtxoProofGate({ sources: () => [sourceOf([a, b])], store });
    const ua = utxo(a.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    const ub = utxo(b.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    await gate.prove([ua, ub]);
    expect(store.entries).toHaveLength(2);
    await gate.retainOnly([ub]);
    expect(store.entries).toEqual([`${b.hash}#0|${outputDigest(ub[1])}`]);
    expect(refs(gate.partition([ua, ub]).proven)).toEqual(refs([ub]));
  });

  it('runs one proof round at a time', async () => {
    const tx = creatingTx();
    const source = sourceOf([tx]);
    const gate = new UtxoProofGate({ sources: () => [source], store: memoryStore() });
    const real = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    const [first, second] = await Promise.all([gate.prove([real]), gate.prove([real])]);
    expect([first, second].sort()).toEqual([false, true]);
    expect(source).toHaveBeenCalledTimes(1);
  });
});

// When a confirming output was first reported: the pages say so when a check has stayed
// unanswered for long. Kept in a store, because the worker is restarted all the time.
describe('UtxoProofGate: when a confirming output was first reported', () => {
  const noSource = () => [vi.fn(async () => new Map<string, string>())];
  const a = utxo('1'.repeat(64), 0, 5_000_000n);
  const b = utxo('2'.repeat(64), 0, 6_000_000n);

  it('notes the first report once and answers the earliest', async () => {
    const seen = memoryStore();
    const gate = new UtxoProofGate({ sources: noSource, store: memoryStore(), seenStore: seen });
    expect(await gate.noteConfirming([], 1_000)).toBe(0);
    expect(await gate.noteConfirming([a], 1_000)).toBe(1_000);
    // A later report of the same output keeps its first time; a new one starts now.
    expect(await gate.noteConfirming([a, b], 9_000)).toBe(1_000);
    expect(await gate.noteConfirming([b], 20_000)).toBe(9_000);
    expect(seen.entries).toEqual([
      `${'1'.repeat(64)}#0|${outputDigest(a[1])}|1000`,
      `${'2'.repeat(64)}#0|${outputDigest(b[1])}|9000`,
    ]);
  });

  it('keeps the time across a restart', async () => {
    const seen = memoryStore();
    const first = new UtxoProofGate({ sources: noSource, store: memoryStore(), seenStore: seen });
    await first.noteConfirming([a], 1_000);
    const second = new UtxoProofGate({ sources: noSource, store: memoryStore(), seenStore: seen });
    expect(await second.noteConfirming([a], 500_000)).toBe(1_000);
  });

  it('starts the clock over when the times cannot be read', async () => {
    const gate = new UtxoProofGate({
      sources: noSource,
      store: memoryStore(),
      seenStore: { load: async () => { throw new Error('IndexedDB closed'); }, save: async () => {} },
    });
    expect(await gate.noteConfirming([a], 7_000)).toBe(7_000);
  });

  it('ignores a stored entry that is not a time', async () => {
    const seen = memoryStore([`${'1'.repeat(64)}#0|${outputDigest(a[1])}|soon`, 'nonsense']);
    const gate = new UtxoProofGate({ sources: noSource, store: memoryStore(), seenStore: seen });
    expect(await gate.noteConfirming([a], 3_000)).toBe(3_000);
  });

  it('drops the time once the output is proven, refused, or gone from the set', async () => {
    const tx = creatingTx();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen = memoryStore();
    const gate = new UtxoProofGate({ sources: () => [sourceOf([tx])], store: memoryStore(), seenStore: seen });
    const real = utxo(tx.hash, 0, 10_000_000n, [[TOKEN, 7n]]);
    const inflated = utxo(tx.hash, 0, 900_000_000n, [[TOKEN, 7n]]);
    await gate.noteConfirming([real, inflated, a], 1_000);
    expect(seen.entries).toHaveLength(3);

    await gate.prove([real, inflated, a]);
    expect(seen.entries).toEqual([`${'1'.repeat(64)}#0|${outputDigest(a[1])}|1000`]);
    await gate.retainOnly([real]);
    expect(seen.entries).toEqual([]);
    warn.mockRestore();
  });
});

describe('unconfirmedFundsOf', () => {
  it('counts the refused outputs, and names the confirming ones beside them', () => {
    const refused = utxo('2'.repeat(64), 0, 900_000_000n);
    const confirming = utxo('1'.repeat(64), 0, 3_000_000n, [[TOKEN, 7n]]);
    expect(unconfirmedFundsOf([refused], [confirming], 1_234)).toEqual({
      count: 1, lovelace: '900000000', units: [],
      confirming: { count: 1, lovelace: '3000000', units: [TOKEN], since: 1_234 },
    });
  });

  it('is the plain summary when nothing is confirming', () => {
    expect(unconfirmedFundsOf([], [], 0)).toEqual({ count: 0, lovelace: '0', units: [] });
  });
});

describe('summarizeUnconfirmed', () => {
  it('sums lovelace and lists token units', () => {
    expect(summarizeUnconfirmed([])).toBe(NO_UNCONFIRMED_FUNDS);
    expect(summarizeUnconfirmed([
      utxo('1'.repeat(64), 0, 3_000_000n, [[TOKEN, 2n]]),
      utxo('2'.repeat(64), 1, 1_500_000n),
    ])).toEqual({ count: 2, lovelace: '4500000', units: [TOKEN] });
  });
});

describe('proofRetryDelayMs', () => {
  it('backs off from 15 s and stops growing at 5 min', () => {
    expect(proofRetryDelayMs(0)).toBe(15_000);
    expect(proofRetryDelayMs(1)).toBe(30_000);
    expect(proofRetryDelayMs(10)).toBe(300_000);
  });
});
