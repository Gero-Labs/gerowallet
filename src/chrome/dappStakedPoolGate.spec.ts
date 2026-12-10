import { describe, it, expect, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { DappStakedPoolGate, type PoolVerdictStore } from './dappStakedPoolGate';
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

const DEPLOYMENT: DappStakingDeployment = {
  id: 'fluidtokens-fldt-v1',
  dappName: 'FluidTokens',
  scriptHash: 'feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1',
  stakedUnits: ['577f0b1342f8f8f4aed3388b80a8535812950c7a892495c0ecdf0f1e0014df10464c4454'],
  proofPolicy: '6cbe83f55737c61f654d5e8f7a0c04fb6e208e76aaa0a7dc4519d36e',
  pools: {
    configScriptHash: '66994f43c47764fc3fdedec722c9b00b6fad18c6ebe7d6829d8a53bb',
    poolNftPolicy: 'bdda596c88f334673c6da8804b133d447f4218a7a8d4dfa372e8a187',
    poolNftNames: ['7b9fcb72be695c9c2627d3b5c523ea217ec10e59e553669ae1f499f963433b01'],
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
    save: async (entries: Record<string, string>) => { store.saved = JSON.parse(JSON.stringify(entries)); },
  };
  return store;
}

const chainSource: TxCborSource = async (ids) => {
  const all: Record<string, string> = { [FLUID_STAKE_TX]: FLUID_STAKE_TX_CBOR, [FLUID_CONFIG_TX]: FLUID_CONFIG_TX_CBOR };
  return new Map(ids.filter((id) => all[id]).map((id) => [id, all[id]]));
};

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
    expect(Object.values(h.store.saved as Record<string, string>)).toEqual(['verified']);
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
    expect(Object.values(h.store.saved as Record<string, string>)).toEqual(['rejected']);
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
    expect(Object.keys(h.store.saved as object)).toHaveLength(1);
    await h.gate.retainOnly([]);
    expect(h.store.saved).toEqual({});
    expect(h.gate.isVerified(realPosition())).toBe(false);
  });
});
