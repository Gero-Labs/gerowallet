import { describe, expect, it } from 'vitest';
import { AGENT_MAX_PAIRINGS, AGENT_PAIRING_NAME_MAX, AGENT_PAIRING_UNUSED_TTL_MS } from './config';
import { createPairingStore, DEFAULT_SCOPES, pairingName } from './pairings';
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

describe('the name an owner gives a paired app', () => {
  it('is stored as typed, trimmed and with runs of white space as one space', () => {
    expect(pairingName('Claude Desktop')).toBe('Claude Desktop');
    expect(pairingName('  Claude \t Desktop \n')).toBe('Claude Desktop');
    expect(pairingName('')).toBe('');
    expect(pairingName('   ')).toBe('');
  });

  it('loses what could restyle the line it is shown in, on the computer or on the phone', () => {
    // A line break becomes a space; direction overrides and zero-width characters go.
    expect(pairingName('Claude\nApproved by Gero')).toBe('Claude Approved by Gero');
    expect(pairingName('Chrome\u202Eexe')).toBe('Chromeexe');
    expect(pairingName('\u2067Gero\u2069')).toBe('Gero');
    expect(pairingName('a\u200Bb\u2060c')).toBe('abc');
    // A lone surrogate is no character.
    expect(pairingName('ab\uD83Ecd')).toBe('abcd');
    // Nothing visible left is no name.
    expect(pairingName('\u200B\u2060')).toBe('');
  });

  it('is normalised (NFC), so the same name is the same bytes on every device', () => {
    expect(pairingName('Bu\u0308ro')).toBe('B\u00FCro');
  });

  it('is counted in characters, and refused past the limit or when it is no string', () => {
    expect(pairingName('x'.repeat(AGENT_PAIRING_NAME_MAX))).toBe('x'.repeat(AGENT_PAIRING_NAME_MAX));
    expect(pairingName('x'.repeat(AGENT_PAIRING_NAME_MAX + 1))).toBeNull();
    // An emoji is one character, and the longest name still fits a request's 160 bytes.
    const robots = '\u{1F916}'.repeat(AGENT_PAIRING_NAME_MAX);
    expect(pairingName(robots)).toBe(robots);
    expect(new TextEncoder().encode(robots).length).toBeLessThanOrEqual(160);
    expect(pairingName(7)).toBeNull();
    expect(pairingName(undefined)).toBeNull();
    expect(pairingName('x'.repeat(10_000))).toBeNull();
  });

  it('a new pairing has none, and a view tells a page the name and never the key', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    expect((await pairings.list())[0].name).toBeNull();
    const view = await pairings.setName(id, 'Claude Desktop');
    expect(view?.name).toBe('Claude Desktop');
    expect((await pairings.get(id))?.name).toBe('Claude Desktop');
    expect(JSON.stringify(await pairings.list())).not.toContain('keyHex');
  });

  it('an empty name takes the name away again', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    await pairings.setName(id, 'Claude Desktop');
    expect((await pairings.setName(id, ''))?.name).toBeNull();
    expect('name' in ([...kv.data.values()][0] as Record<string, unknown>)).toBe(false);
  });

  it('answers nothing for a removed pairing, and writes nothing', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    await pairings.remove(id);
    expect(await pairings.setName(id, 'Claude Desktop')).toBeNull();
    expect(kv.data.size).toBe(0);
  });

  it('keeps the name through a permission change and a usage time, and both of two writes made at once', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    await Promise.all([pairings.setName(id, 'Claude Desktop'), pairings.setScopes(id, { history: true }, async () => undefined), pairings.markUsed(id)]);
    const record = await pairings.get(id);
    expect(record?.name).toBe('Claude Desktop');
    expect(record?.scopes.history).toBe(true);
    expect(record?.usedAt).not.toBeNull();
  });

  it('a row stored before pairings had names still loads, and one with a name that is no name loads without it', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    const row = [...kv.data.values()][0] as Record<string, unknown>;
    expect('name' in row).toBe(false);
    expect((await pairings.get(id))?.name).toBeUndefined();
    row['name'] = 'x'.repeat(AGENT_PAIRING_NAME_MAX + 1);
    expect(await pairings.get(id)).not.toBeNull();
    expect((await pairings.list())[0].name).toBeNull();
    row['name'] = 7;
    expect(await pairings.get(id)).toBeNull();
  });
});

describe('the permissions for all apps, which an app uses until it is given its own', () => {
  const ALL = { balance: true, tokens: true, history: true, address: true, staking: true, unlock: true, trading: true, x402: true, propose: true, phone: false };
  const refuse = async (): Promise<void> => { throw new Error('WRONG_WALLET'); };
  const SHARED_KEY = 'agentAccess:sharedScopes:7';

  it('are the first-pairing permissions until the owner sets them, and a new app starts with them and follows them', async () => {
    const { pairings, kv } = setup();
    expect(await pairings.sharedScopes(7)).toEqual(DEFAULT_SCOPES);
    expect(kv.data.has(SHARED_KEY)).toBe(false);
    const created = await pairings.create(WALLET);
    expect(created).toMatchObject({ ok: true, view: { scopes: DEFAULT_SCOPES, shared: true } });
  });

  it('give a new app what the owner set for all apps, less what may not be given now', async () => {
    const { pairings } = setup();
    await pairings.setSharedScopes(WALLET, ALL, freely);
    expect(await pairings.sharedScopes(7)).toEqual(ALL);
    const all = await pairings.create(WALLET);
    expect(all).toMatchObject({ ok: true, view: { scopes: ALL, shared: true } });
    // The proposals flag is off, say: the app follows, without the permission that cannot be given.
    const held = await pairings.create(WALLET, scope => scope !== 'propose');
    expect(held).toMatchObject({ ok: true, view: { scopes: { ...ALL, propose: false }, shared: true } });
  });

  it('change every app of the wallet that follows them, and no app that has its own or is another wallet\'s', async () => {
    const { pairings, kv } = setup();
    const follower = await paired(pairings);
    const own = await paired(pairings);
    await pairings.setScopes(own, { tokens: false }, freely);
    const elsewhere = await pairings.create({ id: 8, key: OTHER_KEY });
    if (!elsewhere.ok) throw new Error(elsewhere.code);
    const result = await pairings.setSharedScopes(WALLET, { ...DEFAULT_SCOPES, history: true, staking: false }, freely);
    expect(result).toEqual({ scopes: { ...DEFAULT_SCOPES, history: true, staking: false }, changed: [follower], lostPropose: [] });
    expect(kv.data.get(SHARED_KEY)).toEqual({ ...DEFAULT_SCOPES, history: true, staking: false });
    expect(await pairings.get(follower)).toMatchObject({ scopes: { history: true, staking: false }, shared: true });
    expect(await pairings.get(own)).toMatchObject({ scopes: { history: false, staking: true, tokens: false } });
    expect((await pairings.get(own))?.shared).toBeUndefined();
    expect(await pairings.get(elsewhere.view.id)).toMatchObject({ scopes: DEFAULT_SCOPES, shared: true });
    // Wallet 8's permissions for all apps are its own.
    expect(await pairings.sharedScopes(8)).toEqual(DEFAULT_SCOPES);
  });

  it('are left by an app the moment one of its permissions is changed, and joined again when asked', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    expect((await pairings.setScopes(id, { history: true }, freely))?.shared).toBe(false);
    await pairings.setSharedScopes(WALLET, { ...DEFAULT_SCOPES, staking: false }, freely);
    expect((await pairings.get(id))?.scopes).toMatchObject({ history: true, staking: true });
    // Back on the permissions for all apps: it takes them as they are now.
    expect(await pairings.followShared(id, freely)).toEqual({
      view: expect.objectContaining({ shared: true, scopes: { ...DEFAULT_SCOPES, staking: false } }),
      // What joining took away, for the caller to end what was asked under it.
      lost: ['history', 'staking'],
    });
    await pairings.setSharedScopes(WALLET, DEFAULT_SCOPES, freely);
    expect((await pairings.get(id))?.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('reads a pairing made before apps followed anything as having its own', async () => {
    const { pairings, kv } = setup();
    const id = await paired(pairings);
    delete (kv.data.get('agentPairing:' + id) as Record<string, unknown>)['shared'];
    expect((await pairings.list())[0].shared).toBe(false);
    await pairings.setSharedScopes(WALLET, ALL, freely);
    expect((await pairings.get(id))?.scopes).toEqual(DEFAULT_SCOPES);
  });

  it('ask before giving any following app more, and write nothing when one is refused', async () => {
    const { pairings, kv } = setup();
    const first = await paired(pairings);
    const second = await paired(pairings);
    const asked: string[] = [];
    // Narrowing asks nobody, about the set or about a follower.
    const all: string[] = [];
    await pairings.setSharedScopes(WALLET, { ...DEFAULT_SCOPES, staking: false }, async (pairing) => { asked.push(pairing.id); }, async () => { all.push('asked'); });
    expect(asked).toEqual([]);
    expect(all).toEqual([]);
    // Giving the set more asks about the set itself first, even with no follower to gain by it, and a refusal there writes nothing.
    await expect(pairings.setSharedScopes(WALLET, { ...DEFAULT_SCOPES, staking: false, unlock: true }, freely, async (now, next) => {
      expect([now.unlock, next.unlock]).toEqual([false, true]);
      throw new Error('NOT_ENABLED');
    })).rejects.toThrow('NOT_ENABLED');
    expect((await pairings.sharedScopes(7)).unlock).toBe(false);
    // Widening asks about every follower, with what it would hold, and one refusal stops all of it.
    const wider = { ...DEFAULT_SCOPES, history: true };
    await expect(pairings.setSharedScopes(WALLET, wider, async (pairing, target) => {
      asked.push(pairing.id);
      expect(target).toEqual(wider);
      if (pairing.id === second) throw new Error('WRONG_WALLET');
    })).rejects.toThrow('WRONG_WALLET');
    expect(asked).toEqual([first, second]);
    expect(kv.data.get(SHARED_KEY)).toEqual({ ...DEFAULT_SCOPES, staking: false });
    for (const id of [first, second]) expect((await pairings.get(id))?.scopes).toMatchObject({ history: false, staking: false });
    // Joining them again is a widening too, when they hold more than the app does.
    await pairings.setScopes(first, { balance: false }, freely);
    await expect(pairings.followShared(first, refuse)).rejects.toThrow('WRONG_WALLET');
    expect(await pairings.get(first)).toMatchObject({ scopes: { balance: false } });
    expect((await pairings.get(first))?.shared).toBeUndefined();
  });

  // A whole set sent from a page is as old as that page's last read: a permission taken away in
  // another window a moment before would be given back by it.
  it('take a change of the permissions that are named, over the set as it is stored then', async () => {
    const { pairings } = setup();
    const id = await paired(pairings);
    await pairings.setSharedScopes(WALLET, { history: true }, freely);
    const result = await pairings.setSharedScopes(WALLET, { staking: false }, freely);
    expect(result).toEqual({ scopes: { ...DEFAULT_SCOPES, history: true, staking: false }, changed: [id], lostPropose: [] });
    expect((await pairings.get(id))?.scopes).toEqual({ ...DEFAULT_SCOPES, history: true, staking: false });
    // Naming nothing changes nothing.
    expect(await pairings.setSharedScopes(WALLET, {}, refuse)).toEqual({ scopes: { ...DEFAULT_SCOPES, history: true, staking: false }, changed: [], lostPropose: [] });
  });

  // An app paired while a permission of the set could not be given follows without it. Taking
  // something else from all apps is not giving that app the permission it lacks.
  it('take a permission from an app that follows them while it cannot be given one it lacks, and bring it level when it can', async () => {
    const { pairings } = setup();
    await pairings.setSharedScopes(WALLET, { propose: true }, freely);
    const behind = await pairings.create(WALLET, scope => scope !== 'propose');
    if (!behind.ok) throw new Error(behind.code);
    const id = behind.view.id;
    const asked: boolean[] = [];
    const result = await pairings.setSharedScopes(WALLET, { staking: false }, async (_pairing, next) => {
      asked.push(next.propose);
      throw new Error('NOT_AVAILABLE');
    });
    expect(result).toEqual({ scopes: { ...DEFAULT_SCOPES, propose: true, staking: false }, changed: [id], lostPropose: [] });
    expect((await pairings.get(id))?.scopes).toMatchObject({ staking: false, propose: false });
    // It was asked whether the app may be brought level, and the refusal held back only that.
    expect(asked).toEqual([true]);
    // Once it may be given, the next change of the set brings it level.
    await pairings.setSharedScopes(WALLET, { balance: false }, freely);
    expect((await pairings.get(id))?.scopes).toMatchObject({ balance: false, staking: false, propose: true });
    // A permission the change itself gives is still refused as a whole when one app may not have it.
    await expect(pairings.setSharedScopes(WALLET, { history: true }, refuse)).rejects.toThrow('WRONG_WALLET');
    expect((await pairings.sharedScopes(7)).history).toBe(false);
  });

  it('never hold the retired phone permission, and take only known permissions', async () => {
    const { pairings, kv } = setup();
    const result = await pairings.setSharedScopes(WALLET, { ...ALL, phone: true }, freely);
    expect(result?.scopes.phone).toBe(false);
    for (const bad of [null, [], 'all', { sign: true }, { ...ALL, sign: true }, { ...ALL, history: 'yes' }]) {
      expect(await pairings.setSharedScopes(WALLET, bad, freely)).toBeNull();
    }
    expect(await pairings.setSharedScopes({ id: 7, key: 'not-a-digest' }, ALL, freely)).toBeNull();
    // A stored entry that is no set of permissions reads as the first-pairing ones.
    kv.data.set(SHARED_KEY, { history: 'yes' });
    expect(await pairings.sharedScopes(7)).toEqual(DEFAULT_SCOPES);
  });

  it('go with the wallet when it is deleted, and stay when only an earlier wallet\'s pairings are forgotten', async () => {
    const { pairings, kv } = setup();
    await pairings.setSharedScopes(WALLET, ALL, freely);
    await pairings.removeForWallet(7, WALLET.key);
    expect(kv.data.has(SHARED_KEY)).toBe(true);
    await pairings.removeForWallet(7);
    expect(kv.data.has(SHARED_KEY)).toBe(false);
  });
});
