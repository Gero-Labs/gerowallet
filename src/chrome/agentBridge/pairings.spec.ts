import { describe, expect, it } from 'vitest';
import { AGENT_MAX_PAIRINGS, AGENT_PAIRING_UNUSED_TTL_MS } from './config';
import { createPairingStore } from './pairings';
import { countingRandom, freely, memoryKv, OTHER_KEY, WALLET } from './testKit';

/**
 * A pairing row is read and written back in separate private-store calls. These run two writers
 * at once over a store whose every call yields, as IndexedDB's do: without the store's write
 * queue the later write puts back what the other took away.
 */
function setup() {
  const kv = memoryKv();
  let clock = 1_000;
  const pairings = createPairingStore(kv, { now: () => clock, random: countingRandom() });
  return { kv, pairings, tick: (ms: number) => { clock += ms; } };
}

async function paired(pairings: ReturnType<typeof createPairingStore>): Promise<string> {
  const created = await pairings.create(WALLET);
  if (!created.ok) throw new Error(created.code);
  return created.view.id;
}

describe('the wallet a pairing is for', () => {
  it('binds a pairing to the wallet it was made for, and drops a row that names none', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    expect(await pairings.get(id)).toMatchObject({ walletIds: [7], walletKey: WALLET.key });
    // No page is told the identity: a view carries the id only.
    expect(JSON.stringify(await pairings.list())).not.toContain(WALLET.key);
    // A row from before a pairing carried the wallet's identity names no wallet: it is dropped.
    delete ([...kv.data.values()][0] as Record<string, unknown>)['walletKey'];
    expect(await pairings.get(id)).toBeNull();
    expect(await pairings.list()).toEqual([]);
    expect(kv.data.size).toBe(0);
    // No wallet identity, no pairing.
    expect(await pairings.create(null)).toEqual({ ok: false, code: 'NO_WALLET' });
    expect(await pairings.create({ id: 7, key: 'not-a-digest' })).toEqual({ ok: false, code: 'NO_WALLET' });
    expect(kv.data.size).toBe(0);
  });

  it("removes a deleted wallet's pairings and leaves every other", async () => {
    const { pairings } = setup();
    const mine = [await paired(pairings), await paired(pairings)];
    const other = await pairings.create({ id: 8, key: OTHER_KEY });
    if (!other.ok) throw new Error(other.code);
    // A wallet that is open under its own identity keeps its pairings.
    expect(await pairings.removeForWallet(7, WALLET.key)).toEqual([]);
    // The wallet is gone: every pairing made for its id goes.
    expect((await pairings.removeForWallet(7)).sort()).toEqual([...mine].sort());
    expect((await pairings.list()).map(view => view.id)).toEqual([other.view.id]);
    // Another wallet now has id 8: the pairing made for the wallet that had it is gone too.
    expect(await pairings.removeForWallet(8, WALLET.key)).toEqual([other.view.id]);
    expect(await pairings.list()).toEqual([]);
  });
});

describe('forgetting a wallet', () => {
  it("removes every row that names a deleted wallet's id, expired or malformed too", async () => {
    const { pairings, kv } = setup();
    const live = await paired(pairings);
    const lapsed = await paired(pairings);
    // Never used, and made long ago: expired, but still a row with this wallet's id in it.
    (kv.data.get('agentPairing:' + lapsed) as { createdAt: number }).createdAt = -AGENT_PAIRING_UNUSED_TTL_MS;
    // A row that lost its fields still names the wallet.
    kv.data.set('agentPairing:deadbeef', { id: 'deadbeef', walletIds: [7] });
    kv.data.set('agentPairing:cafecafe', { id: 'cafecafe', walletIds: [8] });
    expect((await pairings.removeForWallet(7)).sort()).toEqual([live, lapsed, 'deadbeef'].sort());
    expect([...kv.data.keys()]).toEqual(['agentPairing:cafecafe']);
  });

  // AGENT_STATUS asks this every few seconds while Agentic Wallet is open: with nothing to forget
  // it must not wait behind, or hold up, a write of a pairing row.
  it('does not enter the write queue when there is nothing to forget', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    let release = (): void => undefined;
    const held = pairings.setScopes(id, { history: true }, () => new Promise<void>((resolve) => { release = resolve; }));
    const answered = await Promise.race([
      pairings.removeForWallet(7, WALLET.key),
      new Promise(resolve => setTimeout(() => resolve('waited for the queue'), 50)),
    ]);
    release();
    await held;
    expect(answered).toEqual([]);
  });
});

describe('pairing store writes', () => {
  it('requires separate opt-ins for both new and existing pairings', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    expect((await pairings.get(id))?.scopes).toMatchObject({ trading: false, x402: false });
    const row = [...kv.data.values()][0] as { scopes: Record<string, boolean> };
    delete row.scopes['trading'];
    delete row.scopes['x402'];
    expect((await pairings.list())[0].scopes).toMatchObject({ trading: false, x402: false });
    await pairings.setScopes(id, { trading: true }, freely);
    expect((await pairings.get(id))?.scopes).toMatchObject({ trading: true, x402: false });
  });

  it('keeps proposing payments and the phone request off until the owner turns each on', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    expect((await pairings.get(id))?.scopes).toMatchObject({ propose: false, phone: false });
    // A row written before these permissions existed reads both as off.
    const row = [...kv.data.values()][0] as { scopes: Record<string, boolean> };
    delete row.scopes['propose'];
    delete row.scopes['phone'];
    expect((await pairings.list())[0].scopes).toMatchObject({ propose: false, phone: false });
    await pairings.setScopes(id, { propose: true }, freely);
    expect((await pairings.get(id))?.scopes).toMatchObject({ propose: true, phone: false });
  });

  it('keeps a pairing removed when a usage time is written at the same moment', async () => {
    for (const order of ['use first', 'remove first'] as const) {
      const { pairings, kv } = setup();
      const id = await paired(pairings);
      await Promise.all(order === 'use first'
        ? [pairings.markUsed(id), pairings.remove(id)]
        : [pairings.remove(id), pairings.markUsed(id)]);
      expect(await pairings.list()).toEqual([]);
      expect([...kv.data.keys()]).toEqual([]);
    }
  });

  it('keeps a permission off when a usage time is written at the same moment', async () => {
    for (const order of ['scope first', 'use first'] as const) {
      const { pairings } = setup();
      const id = await paired(pairings);
      await Promise.all(order === 'scope first'
        ? [pairings.setScopes(id, { balance: false }, freely), pairings.markUsed(id)]
        : [pairings.markUsed(id), pairings.setScopes(id, { balance: false }, freely)]);
      const record = await pairings.get(id);
      expect(record?.scopes.balance).toBe(false);
      expect(record?.usedAt).toBe(1_000);
    }
  });

  it('keeps both of two permission changes made at the same moment', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    await Promise.all([pairings.setScopes(id, { balance: false }, freely), pairings.setScopes(id, { tokens: false }, freely)]);
    expect((await pairings.get(id))?.scopes).toMatchObject({ balance: false, tokens: false });
  });

  it('asks before a permission is turned on, judging by the row as it is when the change is written', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    const asked: unknown[] = [];
    const refuse = async (pairing: unknown) => {
      asked.push(pairing);
      throw new Error('refused');
    };
    // Balance starts on. Asked for at the same moment as it is taken away, "on" would turn it back
    // on once the other change is written: that is giving, and it is asked about.
    const [taken, given] = await Promise.allSettled([
      pairings.setScopes(id, { balance: false }, refuse),
      pairings.setScopes(id, { balance: true }, refuse),
    ]);
    expect(taken.status).toBe('fulfilled');
    expect(given.status).toBe('rejected');
    expect((await pairings.get(id))?.scopes.balance).toBe(false);
    // Asked once, with the pairing as a page sees it: no key.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ id, walletIds: [7], scopes: { balance: false } });
    expect(JSON.stringify(asked[0])).not.toContain('keyHex');
  });

  it('asks nothing about a change that turns nothing on', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    const refuse = async () => {
      throw new Error('refused');
    };
    // Tokens is on already and staking is taken away.
    expect((await pairings.setScopes(id, { tokens: true, staking: false }, refuse))?.scopes).toMatchObject({ tokens: true, staking: false });
    // A refused change writes none of its parts.
    await expect(pairings.setScopes(id, { balance: false, history: true }, refuse)).rejects.toThrow('refused');
    expect((await pairings.get(id))?.scopes).toMatchObject({ balance: true, history: false });
  });

  it('answers a permission change for a removed pairing with nothing, and writes nothing', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    const [, changed] = await Promise.all([pairings.remove(id), pairings.setScopes(id, { history: true }, freely)]);
    expect(changed).toBeNull();
    expect([...kv.data.keys()]).toEqual([]);
  });

  it('never makes more pairings than the limit, or two on one port, when asked at once', async () => {
    const { pairings } = setup();
    const made = await Promise.all(Array.from({ length: AGENT_MAX_PAIRINGS + 3 }, () => pairings.create(WALLET)));
    expect(made.filter(result => result.ok)).toHaveLength(AGENT_MAX_PAIRINGS);
    expect(made.filter(result => !result.ok).every(result => !result.ok && result.code === 'TOO_MANY')).toBe(true);
    const list = await pairings.list();
    expect(new Set(list.map(pairing => pairing.port)).size).toBe(AGENT_MAX_PAIRINGS);
    expect(new Set(list.map(pairing => pairing.id)).size).toBe(AGENT_MAX_PAIRINGS);
  });

  it('drops an expired pairing on a read, and a usage time does not bring it back', async () => {
    const { pairings, kv, tick } = setup();
    const id = await paired(pairings);
    tick(AGENT_PAIRING_UNUSED_TTL_MS + 1);
    const [record] = await Promise.all([pairings.get(id), pairings.markUsed(id)]);
    expect(record).toBeNull();
    expect([...kv.data.keys()]).toEqual([]);
  });
});
