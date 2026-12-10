import { describe, it, expect, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { DappStakedPoolGate, MAX_ANCESTORS, MAX_CONCURRENT_FETCHES, MAX_FRONTIERS, type PoolVerdictStore } from './dappStakedPoolGate';
import { MAX_HOPS } from './dappStakedPool';
import { proofRetryDelayMs } from './utxoProofGate';
import { madeOutput, moved, scenario, scriptAddress } from './__fixtures__/dappStakedChain';
import type { DappStakedPosition } from './dappStaked';
import type { PoolCheck } from './dappStakedPool';
import type { DappStakingDeployment } from '@/utils/dappStakingDeployments';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import {
  FLUID_CONFIG_TX,
  FLUID_CONFIG_TX_CBOR,
  FLUID_STAKE_TX,
  FLUID_STAKE_TX_CBOR,
} from './__fixtures__/fluidtokensMainnet';
import * as MOVE from './__fixtures__/fluidtokensMainnetMove';

const DEPLOYMENT: DappStakingDeployment = {
  id: 'fluidtokens-fldt-v1',
  dappName: 'FluidTokens',
  scriptHash: 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1',
  stakedUnits: ['577f0b1342f8f8f4aed3388b80a8535812950c7a892495c0ecdf0f1e0014df10464c4454'],
  proofPolicy: '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e',
  pools: {
    configScriptHash: '66994f43c47764fc3fdedec722c9b00b6fad18c6ebe7d6829d8a53bb',
    poolNftPolicy: 'bdda596c88f334673c6da8804b133d447f4218a7a8d4dfa372e8a187',
    poolNftNames: [
      '7b9fcb72be695c9c2627d3b5c523ea217ec10e59e553669ae1f499f963433b01',
      '45fc40447868f92279f7be6105e3a7999cb1afa74cd72181f9ca461bee4ca102',
    ],
  },
  evidence: { stakingTx: FLUID_STAKE_TX, source: 'test', reviewedAt: '2026-12-10' },
};
const PROOF_NAME = 'f86c92e6da16b0ee1ec5c3b552b379a6fd8c6f6bc050b1e4cf8ed1db6e0e8e1d';

function realPosition(deployment: DappStakingDeployment = DEPLOYMENT): DappStakedPosition {
  const txOut = Serialization.Transaction.fromCbor(FLUID_STAKE_TX_CBOR as never).body().outputs()[1].toCore();
  return {
    utxo: [{ txId: FLUID_STAKE_TX as Cardano.TransactionId, index: 1, address: txOut.address }, txOut],
    deployment,
    proofName: PROOF_NAME,
  };
}

function memoryStore(initial: unknown = undefined): PoolVerdictStore & { saved: unknown } {
  const store = {
    saved: initial,
    load: async () => store.saved,
    save: async (record: unknown) => { store.saved = JSON.parse(JSON.stringify(record)); },
  };
  return store;
}

const ALL_TXS: Record<string, string> = {
  [FLUID_STAKE_TX]: FLUID_STAKE_TX_CBOR,
  [FLUID_CONFIG_TX]: FLUID_CONFIG_TX_CBOR,
  [MOVE.FLUID_MOVE_TX]: MOVE.FLUID_MOVE_TX_CBOR,
  [MOVE.FLUID_MOVE_MINT_TX]: MOVE.FLUID_MOVE_MINT_TX_CBOR,
  [MOVE.FLUID_MOVE_CONFIG_IN_TX]: MOVE.FLUID_MOVE_CONFIG_IN_TX_CBOR,
  [MOVE.FLUID_MOVE_WALLET_IN_A_TX]: MOVE.FLUID_MOVE_WALLET_IN_A_TX_CBOR,
  [MOVE.FLUID_MOVE_WALLET_IN_B_TX]: MOVE.FLUID_MOVE_WALLET_IN_B_TX_CBOR,
  [MOVE.FLUID_MOVE_CONFIG_TX]: MOVE.FLUID_MOVE_CONFIG_TX_CBOR,
};

const chainSource: TxCborSource = async (ids) => new Map(ids.filter((id) => ALL_TXS[id]).map((id) => [id, ALL_TXS[id]]));

const MOVE_NAME = '2ed43175b17eb0878b7373d20fa4481d7b59abf9b37b5749d5567772a5ecdd82';

/** Position `index` of `txId` as the chain holds it, with proof token MOVE_NAME. */
function movePosition(txId: string, index = 1, deployment: DappStakingDeployment = DEPLOYMENT): DappStakedPosition {
  const txOut = Serialization.Transaction.fromCbor(ALL_TXS[txId] as never).body().outputs()[index].toCore();
  return { utxo: [{ txId: txId as Cardano.TransactionId, index, address: txOut.address }, txOut], deployment, proofName: MOVE_NAME };
}

const verdictsOf = (saved: unknown) => (saved as { verdicts: Record<string, string> }).verdicts;
const ancestorsOf = (saved: unknown) => (saved as { ancestors: Record<string, string> }).ancestors;
const frontiersOf = (saved: unknown) => (saved as { frontiers: Record<string, string> }).frontiers;

/** A synthetic chain of `hops` moves as a position, with a source for its transactions. */
function syntheticChain(hops: number) {
  const m = moved(scenario(), hops);
  const position: DappStakedPosition = { utxo: m.utxo, deployment: DEPLOYMENT, proofName: m.proofName };
  const source = vi.fn<TxCborSource>(async (ids) => new Map(ids.filter((id) => m.txs[id]).map((id) => [id, m.txs[id]])));
  return { m, position, source };
}

/** Fires the latest retry until the gate settles on a verdict (or `limit` retries). */
async function retryUntilSettled(h: Harness, position: DappStakedPosition, limit = 50): Promise<number> {
  let runs = 1;
  while (!Object.keys(verdictsOf(h.store.saved ?? { verdicts: {} })).length && runs < limit) {
    expect(h.timers.length).toBe(runs);
    h.timers[runs - 1].fn();
    await h.gate.settled();
    runs++;
  }
  void position;
  return runs;
}

interface Harness {
  gate: DappStakedPoolGate;
  store: ReturnType<typeof memoryStore>;
  onVerdict: ReturnType<typeof vi.fn>;
  timers: { fn: () => void; ms: number }[];
  setActive(value: boolean): void;
}

function harness(opts: { sources?: TxCborSource[]; store?: ReturnType<typeof memoryStore>; check?: (a: never) => PoolCheck } = {}): Harness {
  const timers: { fn: () => void; ms: number }[] = [];
  let active = true;
  const store = opts.store ?? memoryStore();
  const onVerdict = vi.fn();
  const gate = new DappStakedPoolGate({
    sources: () => opts.sources ?? [chainSource],
    store,
    onVerdict,
    active: () => active,
    ...(opts.check ? { check: opts.check as never } : {}),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  });
  return { gate, store, onVerdict, timers, setActive: (v) => { active = v; } };
}

describe('DappStakedPoolGate', () => {
  it('verifies a real FluidTokens position in the background and remembers it', async () => {
    const h = harness();
    await h.gate.ready();
    expect(h.gate.isVerified(realPosition())).toBe(false);

    h.gate.request([realPosition()]);
    await h.gate.settled();

    expect(h.gate.isVerified(realPosition())).toBe(true);
    expect(h.onVerdict).toHaveBeenCalledTimes(1);
    expect(Object.values(verdictsOf(h.store.saved))).toEqual(['verified']);
  });

  it('reads a remembered verdict at login without asking any source', async () => {
    const first = harness();
    first.gate.request([realPosition()]);
    await first.gate.settled();

    const source = vi.fn(chainSource);
    const second = harness({ sources: [source], store: memoryStore(first.store.saved) });
    await second.gate.ready();
    expect(second.gate.isVerified(realPosition())).toBe(true);
    second.gate.request([realPosition()]);
    await second.gate.settled();
    expect(source).not.toHaveBeenCalled();
  });

  it('remembers a rejection and never asks about it again', async () => {
    const check = vi.fn((): PoolCheck => ({ verdict: 'rejected', reason: 'not-a-pool' }));
    const h = harness({ check });
    h.gate.request([realPosition()]);
    await h.gate.settled();
    h.gate.request([realPosition()]);
    await h.gate.settled();

    expect(check).toHaveBeenCalledTimes(1);
    expect(h.gate.isVerified(realPosition())).toBe(false);
    expect(Object.values(verdictsOf(h.store.saved))).toEqual(['rejected']);
  });

  it('never caches a network failure: it backs off and tries again', async () => {
    let failing = true;
    const flaky: TxCborSource = async (ids) => {
      if (failing) throw new Error('offline');
      return chainSource(ids);
    };
    const h = harness({ sources: [flaky] });
    h.gate.request([realPosition()]);
    await h.gate.settled();

    expect(h.gate.isVerified(realPosition())).toBe(false);
    expect(h.store.saved).toBeUndefined();
    expect(h.onVerdict).not.toHaveBeenCalled();
    expect(h.timers).toHaveLength(1);
    const firstDelay = h.timers[0].ms;

    // A push while the retry waits does not start a second check.
    h.gate.request([realPosition()]);
    await h.gate.settled();
    expect(h.timers).toHaveLength(1);

    h.timers[0].fn();
    await h.gate.settled();
    expect(h.timers).toHaveLength(2);
    expect(h.timers[1].ms).toBeGreaterThan(firstDelay);

    failing = false;
    h.timers[1].fn();
    await h.gate.settled();
    expect(h.gate.isVerified(realPosition())).toBe(true);
    expect(h.onVerdict).toHaveBeenCalledTimes(1);
  });

  it('treats a source with no answer as unavailable, not as a rejection', async () => {
    const h = harness({ sources: [async () => new Map()] });
    h.gate.request([realPosition()]);
    await h.gate.settled();
    expect(h.store.saved).toBeUndefined();
    expect(h.timers).toHaveLength(1);
  });

  it('skips a source whose bytes are not the transaction asked for and uses the next', async () => {
    const lying: TxCborSource = async (ids) => new Map(ids.map((id) => [id, FLUID_CONFIG_TX_CBOR]));
    const h = harness({ sources: [lying, chainSource] });
    h.gate.request([realPosition()]);
    await h.gate.settled();
    expect(h.gate.isVerified(realPosition())).toBe(true);
  });

  it('checks a position once while its check is running', async () => {
    let release: () => void = () => undefined;
    const gateOpen = new Promise<void>((r) => { release = r; });
    const source = vi.fn(async (ids: string[]) => {
      await gateOpen;
      return chainSource(ids);
    });
    const h = harness({ sources: [source] });
    h.gate.request([realPosition()]);
    h.gate.request([realPosition()]);
    release();
    await h.gate.settled();
    expect(source.mock.calls.map(([ids]) => ids)).toEqual([[FLUID_STAKE_TX], [FLUID_CONFIG_TX]]);
  });

  it('does not retry or announce once the wallet is no longer served', async () => {
    const h = harness({ sources: [async () => { throw new Error('offline'); }] });
    h.gate.request([realPosition()]);
    await h.gate.settled();
    h.setActive(false);
    h.timers[0].fn();
    await h.gate.settled();
    expect(h.timers).toHaveLength(1);
    expect(h.onVerdict).not.toHaveBeenCalled();
  });

  it('does not announce a verdict that lands after the wallet is no longer served', async () => {
    let release: () => void = () => undefined;
    const wait = new Promise<void>((r) => { release = r; });
    const h = harness({ sources: [async (ids) => { await wait; return chainSource(ids); }] });
    h.gate.request([realPosition()]);
    h.setActive(false);
    release();
    await h.gate.settled();
    expect(h.onVerdict).not.toHaveBeenCalled();
  });

  it('ignores positions of a deployment without pools', async () => {
    const source = vi.fn(chainSource);
    const h = harness({ sources: [source] });
    const { pools: _pools, ...plain } = DEPLOYMENT;
    h.gate.request([realPosition(plain)]);
    await h.gate.settled();
    expect(source).not.toHaveBeenCalled();
  });

  it('does not apply a verdict reached under another pools list', async () => {
    const first = harness();
    first.gate.request([realPosition()]);
    await first.gate.settled();

    const changed = { ...DEPLOYMENT, pools: { ...DEPLOYMENT.pools!, poolNftNames: ['00'] } };
    const second = harness({ store: memoryStore(first.store.saved), check: () => ({ verdict: 'rejected', reason: 'not-a-pool' }) });
    await second.gate.ready();
    expect(second.gate.isVerified(realPosition(changed))).toBe(false);
  });

  it('does not apply a verdict to a report whose value changed', async () => {
    const first = harness();
    first.gate.request([realPosition()]);
    await first.gate.settled();
    const position = realPosition();
    const [txIn, txOut] = position.utxo;
    const inflated = { ...position, utxo: [txIn, { ...txOut, value: { ...txOut.value, coins: txOut.value.coins + 1n } }] as Cardano.Utxo };
    expect(first.gate.isVerified(inflated)).toBe(false);
  });

  it('starts empty from a store that cannot be read or holds junk', async () => {
    const broken = harness({ store: { saved: undefined, load: async () => { throw new Error('idb'); }, save: async () => undefined } });
    await broken.gate.ready();
    expect(broken.gate.isVerified(realPosition())).toBe(false);
    const junk = harness({ store: memoryStore({ x: 'verified-ish', y: 3 }) });
    await junk.gate.ready();
    expect(junk.gate.isVerified(realPosition())).toBe(false);
  });

  it('forgets verdicts of UTxOs no longer held', async () => {
    const h = harness();
    h.gate.request([realPosition()]);
    await h.gate.settled();
    await h.gate.retainOnly([realPosition().utxo]);
    expect(Object.keys(verdictsOf(h.store.saved))).toHaveLength(1);
    await h.gate.retainOnly([]);
    expect(h.store.saved).toEqual({ verdicts: {}, ancestors: {}, frontiers: {} });
    expect(h.gate.isVerified(realPosition())).toBe(false);
  });

  it('follows a re-created mainnet position back to its mint', async () => {
    const h = harness();
    h.gate.request([movePosition(MOVE.FLUID_MOVE_TX)]);
    await h.gate.settled();
    expect(h.gate.isVerified(movePosition(MOVE.FLUID_MOVE_TX))).toBe(true);
    expect(Object.keys(ancestorsOf(h.store.saved)).map((k) => k.split('|')[0]).sort())
      .toEqual([`${MOVE.FLUID_MOVE_MINT_TX}#1`, `${MOVE.FLUID_MOVE_TX}#1`].sort());
  });

  it('verifies a later move from the remembered chain without reading it again', async () => {
    const first = harness();
    first.gate.request([movePosition(MOVE.FLUID_MOVE_MINT_TX)]);
    await first.gate.settled();
    expect(first.gate.isVerified(movePosition(MOVE.FLUID_MOVE_MINT_TX))).toBe(true);

    // After a restart, the position has moved.
    const source = vi.fn(chainSource);
    const second = harness({ sources: [source], store: memoryStore(first.store.saved) });
    second.gate.request([movePosition(MOVE.FLUID_MOVE_TX)]);
    await second.gate.settled();
    expect(second.gate.isVerified(movePosition(MOVE.FLUID_MOVE_TX))).toBe(true);
    const asked = source.mock.calls.flatMap(([ids]) => ids);
    // The move, its inputs up to the holder (the config input, then the remembered position,
    // whose own transaction is read to compare its output): never the stake's config tx.
    expect(asked).toEqual([MOVE.FLUID_MOVE_TX, MOVE.FLUID_MOVE_CONFIG_IN_TX, MOVE.FLUID_MOVE_MINT_TX]);
  });

  it('uses a remembered ancestor only under the same deployment facts', async () => {
    const first = harness();
    first.gate.request([movePosition(MOVE.FLUID_MOVE_MINT_TX)]);
    await first.gate.settled();

    const other = { ...DEPLOYMENT, pools: { ...DEPLOYMENT.pools!, poolNftNames: [...DEPLOYMENT.pools!.poolNftNames, 'ab'] } };
    const source = vi.fn(chainSource);
    const second = harness({ sources: [source], store: memoryStore(first.store.saved) });
    second.gate.request([movePosition(MOVE.FLUID_MOVE_TX, 1, other)]);
    await second.gate.settled();
    expect(source.mock.calls.flatMap(([ids]) => ids)).toContain(MOVE.FLUID_MOVE_CONFIG_TX);
  });

  it('does not use a remembered ancestor whose stored output differs', async () => {
    const first = harness();
    first.gate.request([movePosition(MOVE.FLUID_MOVE_MINT_TX)]);
    await first.gate.settled();
    const saved = JSON.parse(JSON.stringify(first.store.saved));
    for (const key of Object.keys(saved.ancestors)) saved.ancestors[key] = `${MOVE_NAME}|${'0'.repeat(16)}`;

    const source = vi.fn(chainSource);
    const second = harness({ sources: [source], store: memoryStore(saved) });
    second.gate.request([movePosition(MOVE.FLUID_MOVE_TX)]);
    await second.gate.settled();
    expect(second.gate.isVerified(movePosition(MOVE.FLUID_MOVE_TX))).toBe(true);
    expect(source.mock.calls.flatMap(([ids]) => ids)).toContain(MOVE.FLUID_MOVE_CONFIG_TX);
  });

  it('verifies a 40-move chain over several runs, keeping its progress in the store', async () => {
    const { m, position, source } = syntheticChain(40);
    const h = harness({ sources: [source] });
    h.gate.request([position]);
    await h.gate.settled();
    expect(h.gate.isVerified(position)).toBe(false);
    expect(Object.keys(frontiersOf(h.store.saved))).toHaveLength(1);
    // Progress: the next run comes at the first backoff step, not a longer one.
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0].ms).toBe(proofRetryDelayMs(0));

    // A restart resumes from the stored frontier: the top of the chain is not read again.
    const second = harness({ sources: [source], store: memoryStore(h.store.saved) });
    source.mockClear();
    second.gate.request([position]);
    await second.gate.settled();
    expect(second.gate.isVerified(position)).toBe(true);
    expect(source.mock.calls.flatMap(([ids]) => ids)).not.toContain(m.refs[0].slice(0, 64));
    expect(frontiersOf(second.store.saved)).toEqual({});
  });

  it(`rejects for good a chain longer than ${MAX_HOPS} moves, after resuming run by run`, async () => {
    const { position, source } = syntheticChain(MAX_HOPS + 1);
    const h = harness({ sources: [source] });
    h.gate.request([position]);
    await h.gate.settled();
    const runs = await retryUntilSettled(h, position);
    expect(runs).toBeGreaterThan(2);
    expect(Object.values(verdictsOf(h.store.saved))).toEqual(['rejected']);
  }, 60_000);

  it('drops a stored frontier that no longer matches, so the walk can store a new one', async () => {
    const { position, source } = syntheticChain(40);
    const h = harness({ sources: [source] });
    h.gate.request([position]);
    await h.gate.settled();
    const saved = JSON.parse(JSON.stringify(h.store.saved));
    const [key] = Object.keys(frontiersOf(saved));
    const [ref, hops] = frontiersOf(saved)[key].split('|');
    const corrupted = `${ref}|${hops}|${'0'.repeat(16)}`;
    saved.frontiers[key] = corrupted;

    const second = harness({ sources: [source], store: memoryStore(saved) });
    second.gate.request([position]);
    await second.gate.settled();
    expect(frontiersOf(second.store.saved)[key]).toBeDefined();
    expect(frontiersOf(second.store.saved)[key]).not.toBe(corrupted);
  });

  it('backs off further when a run makes no progress', async () => {
    const { position, source } = syntheticChain(40);
    let calls = 0;
    const stalling: TxCborSource = async (ids) => (++calls > 20 ? new Map() : source(ids));
    const h = harness({ sources: [stalling] });
    h.gate.request([position]);
    await h.gate.settled();
    h.timers[0].fn();
    await h.gate.settled();
    expect(h.timers[1].ms).toBeGreaterThan(h.timers[0].ms);
  });

  it('verifies a move with more script inputs before its holder than one run reads, resuming inside the move', async () => {
    // Forty inputs at another Plutus script, each with a spend redeemer, before the position.
    const made = Array.from({ length: 40 }, (_, i) => madeOutput(
      { address: scriptAddress('ab'.repeat(28)), value: { coins: 1_000_000n } }, (i + 0x30).toString(16).padStart(2, '0'),
    ));
    const refs = made.map((f) => f.ref);
    const m = moved(scenario(), 1, () => ({ extraInputs: refs, spends: refs, holderLast: true }));
    for (const f of made) Object.assign(m.txs, f.txs);
    const position: DappStakedPosition = { utxo: m.utxo, deployment: DEPLOYMENT, proofName: m.proofName };
    const source = vi.fn<TxCborSource>(async (ids) => new Map(ids.filter((id) => m.txs[id]).map((id) => [id, m.txs[id]])));
    const h = harness({ sources: [source] });
    h.gate.request([position]);
    await h.gate.settled();
    expect(h.gate.isVerified(position)).toBe(false);
    // The frontier is the position itself, with the inputs read so far: progress, so the first backoff step.
    const [stored] = Object.values(frontiersOf(h.store.saved));
    expect(stored.split('|').slice(0, 2)).toEqual([m.refs[0], '0']);
    expect(Number(stored.split('|')[3])).toBeGreaterThan(0);
    expect(h.timers[0].ms).toBe(proofRetryDelayMs(0));

    // The next run starts where the last stopped: none of the inputs already read is fetched again.
    source.mockClear();
    h.timers[0].fn();
    await h.gate.settled();
    expect(h.gate.isVerified(position)).toBe(true);
    const fetched = new Set(source.mock.calls.flatMap(([ids]) => ids));
    const read = Number(stored.split('|')[3]);
    const moveTx = Serialization.Transaction.fromCbor(m.txs[m.refs[0].slice(0, 64)] as never);
    const bodyRefs = moveTx.body().inputs().toCore().map((i) => String(i.txId));
    expect(bodyRefs.slice(0, read).filter((id) => fetched.has(id))).toEqual([]);
  });

  it('backs off further when every run refuses the stored scan (a witness set that changes each run), and never rejects', async () => {
    const made = Array.from({ length: 40 }, (_, i) => madeOutput(
      { address: scriptAddress('ab'.repeat(28)), value: { coins: 1_000_000n } }, (i + 0x30).toString(16).padStart(2, '0'),
    ));
    const refs = made.map((f) => f.ref);
    // Two witness sets for one body: all forty fillers redeemed, or all but the first (another scan order).
    const a = moved(scenario(), 1, () => ({ extraInputs: refs, spends: refs, holderLast: true }));
    const b = moved(scenario(), 1, () => ({ extraInputs: refs, spends: refs.slice(1), holderLast: true }));
    expect(b.refs).toEqual(a.refs);
    for (const f of made) Object.assign(a.txs, f.txs);
    let version = a.txs;
    const source: TxCborSource = async (ids) => new Map(ids.filter((id) => version[id]).map((id) => [id, version[id]]));
    const position: DappStakedPosition = { utxo: a.utxo, deployment: DEPLOYMENT, proofName: a.proofName };
    const h = harness({ sources: [source] });
    h.gate.request([position]);
    await h.gate.settled();
    const [key] = Object.keys(frontiersOf(h.store.saved));
    const firstStored = frontiersOf(h.store.saved)[key];
    expect(firstStored).toMatch(/\|[0-9a-f]{64}$/);
    expect(h.timers[0].ms).toBe(proofRetryDelayMs(0));

    for (let run = 1; run <= 3; run++) {
      version = { ...a.txs, [a.refs[0].slice(0, 64)]: (run % 2 ? b : a).txs[a.refs[0].slice(0, 64)] };
      h.timers[run - 1].fn();
      await h.gate.settled();
      // The stored scan was refused and the move read again: a frontier, but no progress.
      expect(frontiersOf(h.store.saved)[key]).toBeDefined();
      expect(h.timers[run].ms).toBeGreaterThan(h.timers[run - 1].ms);
    }
    expect(verdictsOf(h.store.saved)).toEqual({});
  });

  it(`keeps a frontier only while its position is held, at most ${MAX_FRONTIERS}`, async () => {
    const { position, source } = syntheticChain(40);
    const many = Object.fromEntries(Array.from({ length: MAX_FRONTIERS + 5 }, (_, i) => [
      `${i.toString(16).padStart(64, '0')}#0|d|fp`, `${'ab'.repeat(32)}#0|3|${'0'.repeat(16)}`,
    ]));
    const h = harness({ sources: [source], store: memoryStore({ verdicts: {}, ancestors: {}, frontiers: many }) });
    h.gate.request([position]);
    await h.gate.settled();
    expect(Object.keys(frontiersOf(h.store.saved))).toHaveLength(MAX_FRONTIERS);
    await h.gate.retainOnly([position.utxo]);
    expect(Object.keys(frontiersOf(h.store.saved))).toHaveLength(1);
    await h.gate.retainOnly([]);
    expect(frontiersOf(h.store.saved)).toEqual({});
  });

  it('does not share a fetch that failed with the rest of the run', async () => {
    let throwOnce = true;
    const source = vi.fn(chainSource);
    let slowRelease: () => void = () => undefined;
    const slow = new Promise<void>((r) => { slowRelease = r; });
    const check = async (args: { cbor: (id: string) => string | undefined; position: Cardano.Utxo }): Promise<PoolCheck> => {
      if (args.position[0].index === 5 && !args.cbor(FLUID_STAKE_TX)) return { verdict: 'need', txId: FLUID_STAKE_TX };
      return args.cbor(FLUID_CONFIG_TX) ? { verdict: 'verified', chain: [] } : { verdict: 'need', txId: FLUID_CONFIG_TX };
    };
    const sources = () => {
      if (throwOnce) { throwOnce = false; throw new Error('sources unavailable'); }
      return [async (ids: string[]) => { if (ids[0] === FLUID_STAKE_TX) await slow; return source(ids); }];
    };
    const timers: { fn: () => void; ms: number }[] = [];
    const gate = new DappStakedPoolGate({
      sources, store: memoryStore(), onVerdict: vi.fn(), active: () => true, check: check as never,
      setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    });
    const a = realPosition();
    const b = { ...a, utxo: [{ ...a.utxo[0], index: 5 }, a.utxo[1]] as Cardano.Utxo };
    gate.request([a, b]);
    // a's fetch of the config tx fails; b asks for it only afterwards, in the same run.
    await new Promise((r) => setTimeout(r, 0));
    slowRelease();
    await gate.settled();
    expect(gate.isVerified(a)).toBe(false);
    expect(gate.isVerified(b)).toBe(true);
  });

  it('keeps the ancestors of a proof token still held, and forgets the rest', async () => {
    const h = harness();
    h.gate.request([movePosition(MOVE.FLUID_MOVE_MINT_TX), realPosition()]);
    await h.gate.settled();
    expect(Object.keys(ancestorsOf(h.store.saved))).toHaveLength(2);
    // The MOVE position moved (a new out-ref, same proof token); the FLUID one was unstaked.
    await h.gate.retainOnly([movePosition(MOVE.FLUID_MOVE_TX).utxo]);
    expect(Object.keys(ancestorsOf(h.store.saved)).map((k) => k.split('|')[0])).toEqual([`${MOVE.FLUID_MOVE_MINT_TX}#1`]);
  });

  it(`remembers at most ${MAX_ANCESTORS} ancestors, dropping the oldest`, async () => {
    const many = Object.fromEntries(Array.from({ length: MAX_ANCESTORS + 10 }, (_, i) => [
      `${i.toString(16).padStart(64, '0')}#0|fp`, `${'ab'.repeat(32)}|${'0'.repeat(16)}`,
    ]));
    const h = harness({ store: memoryStore({ verdicts: {}, ancestors: many }) });
    h.gate.request([realPosition()]);
    await h.gate.settled();
    const kept = Object.keys(ancestorsOf(h.store.saved));
    expect(kept).toHaveLength(MAX_ANCESTORS);
    expect(kept).not.toContain(`${'0'.repeat(64)}#0|fp`);
    expect(kept.some((k) => k.startsWith(`${FLUID_STAKE_TX}#1|`))).toBe(true);
  });

  it('fetches a transaction once for every position of one run that needs it', async () => {
    const source = vi.fn(chainSource);
    const check = (args: { cbor: (id: string) => string | undefined }): PoolCheck => (args.cbor(FLUID_CONFIG_TX)
      ? { verdict: 'verified', chain: [] }
      : { verdict: 'need', txId: FLUID_CONFIG_TX });
    const h = harness({ sources: [source], check: check as never });
    const a = realPosition();
    const b = { ...a, utxo: [{ ...a.utxo[0], index: 5 }, a.utxo[1]] as Cardano.Utxo };
    h.gate.request([a, b]);
    await h.gate.settled();
    expect(h.gate.isVerified(a) && h.gate.isVerified(b)).toBe(true);
    expect(source).toHaveBeenCalledTimes(1);
  });

  it(`fetches at most ${MAX_CONCURRENT_FETCHES} transactions at a time`, async () => {
    const ids = Object.keys(ALL_TXS);
    let inFlight = 0;
    let most = 0;
    const source: TxCborSource = async (asked) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return chainSource(asked);
    };
    const check = (args: { cbor: (id: string) => string | undefined; position: Cardano.Utxo }): PoolCheck => {
      const want = ids[args.position[0].index];
      return args.cbor(want) ? { verdict: 'verified', chain: [] } : { verdict: 'need', txId: want };
    };
    const h = harness({ sources: [source], check: check as never });
    const base = realPosition();
    h.gate.request(ids.map((_, i) => ({ ...base, utxo: [{ ...base.utxo[0], index: i }, base.utxo[1]] as Cardano.Utxo })));
    await h.gate.settled();
    expect(most).toBe(MAX_CONCURRENT_FETCHES);
    expect(Object.values(verdictsOf(h.store.saved))).toHaveLength(ids.length);
  });
});

