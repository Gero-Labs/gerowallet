import { describe, expect, it, vi } from 'vitest';
import { AGENT_BRIDGE_MESSAGES } from '../agentBridgeMessages';
import { CONTENT_SCRIPT_OPTIONS_METHODS, EXTENSION_PAGE_ONLY_METHODS } from '../senderTrust';
import { createActivityLog } from './activity';
import { createAgentBridge } from './bridge';
import { createPairingStore } from './pairings';
import { AgentSettingsError, createAgentSettings } from './settings';
import { countingRandom, memoryKv, OTHER_KEY, WALLET } from './testKit';

interface State {
  flag?: boolean; on?: boolean; walletId?: number | null; key?: string; unserved?: string | null; proposalsFlag?: boolean; phone?: boolean;
  routeFlag?: boolean; phoneShows?: boolean;
}

function setup(state: State = {}) {
  const kv = memoryKv();
  const now = () => 1;
  const random = countingRandom();
  const pairings = createPairingStore(kv, { now, random });
  const activity = createActivityLog(kv, now);
  const bridge = createAgentBridge({ pairings, activity, now, random, enabled: async () => true, wallet: () => null,
    lock: async () => true, openUnlock: async () => ({ closed: new Promise<void>(() => undefined) }) });
  let on = state.on ?? true;
  const refresh = vi.fn(async () => undefined);
  const restart = vi.fn(async () => undefined);
  const forgetWallet = vi.fn(async (_walletId: number) => undefined);
  const proposals = vi.fn(async (data: Record<string, unknown>) => ({ asked: data['action'] }));
  const cancelProposals = vi.fn(async (_pairingId: string) => undefined);
  const cancelAllProposals = vi.fn(async () => undefined);
  const forgetProposalSettings = vi.fn(async (_pairingId: string) => undefined);
  const keepProposalSettings = vi.fn(async (_live: readonly string[]) => undefined);
  const settings = createAgentSettings({
    proposals, cancelProposals, cancelAllProposals, forgetProposalSettings, keepProposalSettings,
    proposalsFlagOn: async () => state.proposalsFlag ?? true,
    phoneAvailable: () => state.phone ?? true,
    routeFlagOn: async () => state.routeFlag ?? true,
    phoneShowsRequests: () => state.phoneShows ?? false,
    pairings, activity, bridge,
    flagOn: async () => state.flag ?? true,
    switchOn: async () => on,
    setSwitch: async (value) => { on = value; },
    unlockedWallet: () => (state.walletId === null ? null : { id: state.walletId ?? 7, key: state.key ?? WALLET.key, unserved: state.unserved ?? null }),
    linkStates: () => ({}),
    refresh, restart, forgetWallet,
  });
  return { settings, kv, refresh, restart, state, pairings, activity, forgetWallet, proposals, cancelProposals, cancelAllProposals, forgetProposalSettings, keepProposalSettings };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'none';
  } catch (error) {
    return error instanceof AgentSettingsError ? error.code : 'other';
  }
}

describe('agent settings messages', () => {
  it('are extension-page only', () => {
    for (const method of AGENT_BRIDGE_MESSAGES) {
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
      expect(CONTENT_SCRIPT_OPTIONS_METHODS.has(method)).toBe(false);
    }
  });

  it('pairs only while the flag and the switch are on and a wallet is unlocked', async () => {
    expect(await code(setup({ flag: false }).settings.AGENT_PAIR_START({}))).toBe('NOT_AVAILABLE');
    expect(await code(setup({ on: false }).settings.AGENT_PAIR_START({}))).toBe('NOT_ENABLED');
    expect(await code(setup({ walletId: null }).settings.AGENT_PAIR_START({}))).toBe('NO_WALLET');
    // The network list is a rule on pairing too, not only on reads.
    for (const unserved of ['NETWORK_NOT_ALLOWED', 'CHAIN_NOT_SUPPORTED']) {
      const { settings, pairings } = setup({ unserved });
      expect(await code(settings.AGENT_PAIR_START({}))).toBe(unserved);
      expect(await pairings.list()).toEqual([]);
    }
    expect(await code(setup({ flag: false }).settings.AGENT_SET_ENABLED({ enabled: true }))).toBe('NOT_AVAILABLE');
  });

  // A PassKey wallet takes the highest id plus one, so the id of a deleted wallet comes back.
  it('gives nothing more to a pairing whose wallet id now belongs to another wallet, and stops listing it', async () => {
    const { settings, state, restart, kv } = setup();
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    state.key = OTHER_KEY;
    expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { history: true } }))).toBe('WRONG_WALLET');
    // The wallet it was made for no longer exists under that id: the pairing is forgotten.
    expect(await settings.AGENT_STATUS({})).toMatchObject({ walletId: 7, pairings: [] });
    expect(restart).toHaveBeenCalledWith(pairing.id);
    expect([...kv.data.keys()].filter(key => key.startsWith('agentPairing:'))).toEqual([]);
  });

  it("removes a deleted wallet's pairings, their logs and its payment records, whatever the switches say", async () => {
    const { settings, pairings, activity, restart, forgetWallet } = setup({ flag: false, on: false, walletId: null });
    const mine = await pairings.create(WALLET);
    const other = await pairings.create({ id: 8, key: OTHER_KEY });
    if (!mine.ok || !other.ok) throw new Error('pairing');
    await activity.record(mine.view.id, 'get_balance', 'ok');
    await activity.record(other.view.id, 'get_balance', 'ok');
    expect(await settings.AGENT_WALLET_REMOVED({ walletId: 7 })).toEqual({ removed: [mine.view.id] });
    expect((await pairings.list()).map(view => view.id)).toEqual([other.view.id]);
    // A read finishing after deletion must not re-create the removed log.
    await activity.record(mine.view.id, 'compare_swap_quotes', 'NOT_PAIRED');
    expect(await activity.list(mine.view.id)).toEqual([]);
    expect(await activity.list(other.view.id)).toHaveLength(1);
    expect(restart).toHaveBeenCalledWith(mine.view.id);
    expect(forgetWallet).toHaveBeenCalledWith(7);
    // The wallet's payment records go even when no pairing named it.
    expect(await settings.AGENT_WALLET_REMOVED({ walletId: 9 })).toEqual({ removed: [] });
    expect(forgetWallet).toHaveBeenCalledWith(9);
    for (const walletId of [undefined, '7', 7.5, null]) {
      expect(await code(settings.AGENT_WALLET_REMOVED({ walletId } as never))).toBe('BAD_REQUEST');
    }
  });

  it('shows the code once and never a key', async () => {
    const { settings, refresh } = setup();
    const started = await settings.AGENT_PAIR_START({}) as { code: string; pairing: { id: string } };
    expect(started.code).toMatch(/^gero1:\d{5}:[0-9a-f]{8}:[a-z2-7]{26}$/);
    expect(refresh).toHaveBeenCalled();
    const status = JSON.stringify(await settings.AGENT_STATUS({}));
    const secret = started.code.split(':').at(-1) ?? '';
    expect(secret).toHaveLength(26);
    expect(status).not.toContain(secret);
    expect(status).not.toContain('keyHex');
    expect(status).toContain(started.pairing.id);
  });

  it('removes a pairing with its activity and restarts the connection', async () => {
    const { settings, kv, restart } = setup();
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    kv.data.set(`agentActivity:${pairing.id}`, [{ at: 1, method: 'get_balance', outcome: 'ok' }]);
    await settings.AGENT_REMOVE_PAIRING({ id: pairing.id });
    expect([...kv.data.keys()].filter(k => k.includes(pairing.id))).toEqual([]);
    expect(restart).toHaveBeenCalled();
  });

  it('takes only known scopes with boolean values', async () => {
    const { settings } = setup();
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { sign: true } }))).toBe('BAD_REQUEST');
    expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { history: 'yes' } }))).toBe('BAD_REQUEST');
    expect(await settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { history: true } })).toMatchObject({ pairing: { scopes: { history: true } } });
    expect(await code(settings.AGENT_SET_SCOPES({ id: '../x', scopes: {} }))).toBe('BAD_REQUEST');
  });

  it('gives a pairing more to read only from its own unlocked wallet, and takes away from anywhere', async () => {
    const { settings, state, pairings } = setup();
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    const scopes = async () => (await pairings.list())[0].scopes;

    for (const walletId of [8, null]) {
      state.walletId = walletId;
      expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { history: true } }))).toBe('WRONG_WALLET');
      expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { balance: false, unlock: true } }))).toBe('WRONG_WALLET');
      expect(await scopes()).toMatchObject({ history: false, unlock: false, balance: true });
      // Naming a permission it already has gives nothing, so it is not refused.
      expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { tokens: true, staking: false } }))).toBe('none');
      expect(await scopes()).toMatchObject({ tokens: true, staking: false });
    }

    state.walletId = 7;
    expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { history: true } }))).toBe('none');
    expect(await scopes()).toMatchObject({ history: true });
  });

  it('tells the page which wallet is open and whether it can be paired', async () => {
    expect(await setup().settings.AGENT_STATUS({})).toMatchObject({ walletId: 7, canPair: true });
    expect(await setup({ unserved: 'NETWORK_NOT_ALLOWED' }).settings.AGENT_STATUS({})).toMatchObject({ walletId: 7, canPair: false });
    expect(await setup({ walletId: null }).settings.AGENT_STATUS({})).toMatchObject({ walletId: null, canPair: false });
  });

  it('removes and narrows a pairing with the flag and the switch off', async () => {
    const state: State = {};
    const { settings, pairings } = setup(state);
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    state.flag = false;
    await settings.AGENT_SET_ENABLED({ enabled: false });
    expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { balance: false } }))).toBe('none');
    expect((await pairings.list())[0].scopes.balance).toBe(false);
    expect(await code(settings.AGENT_REMOVE_PAIRING({ id: pairing.id }))).toBe('none');
    expect(await pairings.list()).toEqual([]);
  });

  it('gives a pairing nothing more while the flag or the switch is off', async () => {
    const state: State = {};
    const { settings, pairings } = setup(state);
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    const widen = () => code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { history: true } }));

    state.flag = false;
    expect(await widen()).toBe('NOT_AVAILABLE');
    state.flag = true;
    await settings.AGENT_SET_ENABLED({ enabled: false });
    expect(await widen()).toBe('NOT_ENABLED');
    expect((await pairings.list())[0].scopes.history).toBe(false);
    // Naming what it already has gives nothing, so it is not refused.
    expect(await code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { balance: true } }))).toBe('none');

    await settings.AGENT_SET_ENABLED({ enabled: true });
    expect(await widen()).toBe('none');
    expect((await pairings.list())[0].scopes.history).toBe(true);
  });

  it.each([
    ['Gero has the connector off', 'NOT_AVAILABLE'],
    ['the person has it switched off', 'NOT_ENABLED'],
    ['another wallet is open', 'WRONG_WALLET'],
    ['the wallet is locked', 'WRONG_WALLET'],
  ] as const)('does not turn a permission back on beside a request taking it away while %s', async (why, refusal) => {
    const state: State = {};
    const { settings, pairings } = setup(state);
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    if (why === 'Gero has the connector off') state.flag = false;
    if (why === 'the person has it switched off') await settings.AGENT_SET_ENABLED({ enabled: false });
    if (why === 'another wallet is open') state.walletId = 8;
    if (why === 'the wallet is locked') state.walletId = null;
    const change = (balance: boolean) => code(settings.AGENT_SET_SCOPES({ id: pairing.id, scopes: { balance } }));

    // Balance is on, so "on" alone gives nothing. Sent at the same moment as "off", it is written
    // after it, and would give the permission back.
    expect(await Promise.all([change(false), change(true)])).toEqual(['none', refusal]);
    expect((await pairings.list())[0].scopes.balance).toBe(false);
  });

  it('serves the owner\'s proposal actions only for the open wallet while the connector is on', async () => {
    const ask = { walletId: 7, action: 'list' };
    expect(await code(setup({ flag: false }).settings.AGENT_PROPOSALS(ask))).toBe('NOT_AVAILABLE');
    expect(await code(setup({ on: false }).settings.AGENT_PROPOSALS(ask))).toBe('NOT_AVAILABLE');
    expect(await code(setup({ walletId: null }).settings.AGENT_PROPOSALS(ask))).toBe('WRONG_WALLET');
    expect(await code(setup({ walletId: 8 }).settings.AGENT_PROPOSALS(ask))).toBe('WRONG_WALLET');
    expect(await code(setup({ unserved: 'NETWORK_NOT_ALLOWED' }).settings.AGENT_PROPOSALS(ask))).toBe('WRONG_WALLET');
    const { settings, proposals } = setup();
    expect(await settings.AGENT_PROPOSALS(ask)).toEqual({ asked: 'list' });
    expect(proposals).toHaveBeenCalledWith(ask);
  });

  it('ends a removed pairing\'s open proposal', async () => {
    const { settings, cancelProposals } = setup();
    const started = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    await settings.AGENT_REMOVE_PAIRING({ id: started.pairing.id });
    expect(cancelProposals).toHaveBeenCalledWith(started.pairing.id);
  });

  it('gives the payment permissions only while proposals are on, and the phone request only where it can work', async () => {
    const paired = async (state: State) => {
      const t = setup(state);
      const started = await t.settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
      return { ...t, id: started.pairing.id };
    };
    // The page hides them while the proposals flag is off; the worker refuses them too.
    const off = await paired({ proposalsFlag: false });
    expect(await code(off.settings.AGENT_SET_SCOPES({ id: off.id, scopes: { propose: true } }))).toBe('NOT_AVAILABLE');
    expect(await code(off.settings.AGENT_SET_SCOPES({ id: off.id, scopes: { propose: true, phone: true } }))).toBe('NOT_AVAILABLE');
    // Another permission is not held back by that flag.
    expect(await code(off.settings.AGENT_SET_SCOPES({ id: off.id, scopes: { history: true } }))).toBe('none');
    expect((await off.pairings.get(off.id))?.scopes).toMatchObject({ propose: false, phone: false, history: true });

    // The phone request does nothing without the permission to propose, and needs a phone to ask.
    const on = await paired({});
    expect(await code(on.settings.AGENT_SET_SCOPES({ id: on.id, scopes: { phone: true } }))).toBe('BAD_REQUEST');
    expect(await code(on.settings.AGENT_SET_SCOPES({ id: on.id, scopes: { propose: true, phone: true } }))).toBe('none');
    const noPhone = await paired({ phone: false });
    expect(await code(noPhone.settings.AGENT_SET_SCOPES({ id: noPhone.id, scopes: { propose: true, phone: true } }))).toBe('PHONE_UNAVAILABLE');
    expect(await code(noPhone.settings.AGENT_SET_SCOPES({ id: noPhone.id, scopes: { propose: true } }))).toBe('none');
    expect((await noPhone.settings.AGENT_STATUS({}) as { phoneApproval: boolean }).phoneApproval).toBe(false);
    expect((await on.settings.AGENT_STATUS({}) as { phoneApproval: boolean }).phoneApproval).toBe(true);
  });

  it('ends open requests when a payment permission is taken away or the connector is switched off', async () => {
    const { settings, cancelProposals, cancelAllProposals } = setup();
    const { pairing: { id } } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    await settings.AGENT_SET_SCOPES({ id, scopes: { propose: true, phone: true } });
    expect(cancelProposals).not.toHaveBeenCalled();
    await settings.AGENT_SET_SCOPES({ id, scopes: { phone: false } });
    expect(cancelProposals).toHaveBeenCalledTimes(1);
    await settings.AGENT_SET_SCOPES({ id, scopes: { propose: false } });
    expect(cancelProposals).toHaveBeenCalledTimes(2);
    // A permission that has nothing to do with payments ends nothing.
    await settings.AGENT_SET_SCOPES({ id, scopes: { tokens: false } });
    expect(cancelProposals).toHaveBeenCalledTimes(2);
    await settings.AGENT_SET_ENABLED({ enabled: false });
    expect(cancelAllProposals).toHaveBeenCalledTimes(1);
  });

  it('names a pairing for its owner, and takes the name away again', async () => {
    const { settings } = setup();
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string; name: string | null } };
    expect(pairing.name).toBeNull();
    const named = await settings.AGENT_SET_NAME({ id: pairing.id, name: '  Claude\nDesktop ' }) as { pairing: { name: string | null } };
    expect(named.pairing.name).toBe('Claude Desktop');
    const status = await settings.AGENT_STATUS({}) as { pairings: { name: string | null }[] };
    expect(status.pairings[0].name).toBe('Claude Desktop');
    const cleared = await settings.AGENT_SET_NAME({ id: pairing.id, name: '' }) as { pairing: { name: string | null } };
    expect(cleared.pairing.name).toBeNull();
  });

  it('refuses a name that is none, a pairing that is none, and any naming while its flag is off', async () => {
    const { settings, state } = setup();
    const { pairing } = await settings.AGENT_PAIR_START({}) as { pairing: { id: string } };
    expect(await code(settings.AGENT_SET_NAME({ id: pairing.id, name: 'x'.repeat(41) }))).toBe('BAD_NAME');
    expect(await code(settings.AGENT_SET_NAME({ id: pairing.id, name: 7 }))).toBe('BAD_NAME');
    expect(await code(settings.AGENT_SET_NAME({ id: pairing.id }))).toBe('BAD_NAME');
    expect(await code(settings.AGENT_SET_NAME({ id: 'nope', name: 'x' }))).toBe('BAD_REQUEST');
    expect(await code(settings.AGENT_SET_NAME({ id: 'deadbeef', name: 'x' }))).toBe('BAD_REQUEST');
    state.routeFlag = false;
    expect(await code(settings.AGENT_SET_NAME({ id: pairing.id, name: 'Claude Desktop' }))).toBe('NOT_AVAILABLE');
    expect((await settings.AGENT_STATUS({}) as { pairings: { name: string | null }[] }).pairings[0].name).toBeNull();
  });

  it('tells the page whether names are offered and whether the phone shows a request in full', async () => {
    type Status = { naming: boolean; phoneShowsRequests: boolean };
    expect(await setup().settings.AGENT_STATUS({})).toMatchObject({ naming: true, phoneShowsRequests: false });
    expect(await setup({ phoneShows: true }).settings.AGENT_STATUS({})).toMatchObject({ naming: true, phoneShowsRequests: true });
    // Its flag off: neither, whatever the phone says.
    expect(await setup({ routeFlag: false, phoneShows: true }).settings.AGENT_STATUS({}) as Status).toMatchObject({ naming: false, phoneShowsRequests: false });
    // No phone to ask, or no wallet open: the phone shows nothing.
    expect(await setup({ phone: false, phoneShows: true }).settings.AGENT_STATUS({}) as Status).toMatchObject({ phoneShowsRequests: false });
    expect(await setup({ walletId: null, phoneShows: true }).settings.AGENT_STATUS({}) as Status).toMatchObject({ phoneShowsRequests: false });
  });

  it('reads the gates again when a page says the flag mirror changed', async () => {
    const { settings, refresh } = setup();
    expect(await settings.AGENT_REFRESH({})).toEqual({});
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('settings for all apps, and one app\'s own', () => {
  const FIRST = { balance: true, tokens: true, history: false, address: true, staking: true, unlock: false, trading: false, x402: false, propose: false, phone: false };
  type Status = { sharedScopes: Record<string, boolean> | null; pairings: Array<{ id: string; shared: boolean; scopes: Record<string, boolean> }> };
  const pair = async (t: ReturnType<typeof setup>) => ((await t.settings.AGENT_PAIR_START({})) as { pairing: { id: string; shared: boolean; scopes: Record<string, boolean> } }).pairing;
  const statusOf = async (t: ReturnType<typeof setup>) => (await t.settings.AGENT_STATUS({})) as Status;

  it('tells the page the open wallet\'s permissions for all apps, and which apps follow them', async () => {
    const t = setup();
    const follower = await pair(t);
    const own = await pair(t);
    await t.settings.AGENT_SET_SCOPES({ id: own.id, scopes: { history: true } });
    const status = await statusOf(t);
    expect(status.sharedScopes).toEqual(FIRST);
    expect(status.pairings.map(p => [p.id, p.shared])).toEqual([[follower.id, true], [own.id, false]]);
    // No wallet open: there is no "all apps" to speak of.
    t.state.walletId = null;
    expect((await statusOf(t)).sharedScopes).toBeNull();
  });

  it('changes the permissions of every app that follows, and of no app that has its own', async () => {
    const t = setup();
    const follower = await pair(t);
    const own = await pair(t);
    await t.settings.AGENT_SET_SCOPES({ id: own.id, scopes: { tokens: false } });
    const answer = await t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { ...FIRST, history: true, propose: true } });
    expect(answer).toMatchObject({ scopes: { history: true, propose: true }, changed: [follower.id] });
    const status = await statusOf(t);
    expect(status.sharedScopes).toMatchObject({ history: true, propose: true });
    expect(status.pairings.find(p => p.id === follower.id)?.scopes).toMatchObject({ history: true, propose: true });
    expect(status.pairings.find(p => p.id === own.id)?.scopes).toMatchObject({ history: false, propose: false, tokens: false });
    // And a new app starts with them.
    expect((await pair(t)).scopes).toMatchObject({ history: true, propose: true });
  });

  it('gives all apps more only as one app is given more: the connector on, proposals on for the payment permission, the wallet open', async () => {
    const wider = { walletId: 7, scopes: { ...FIRST, history: true } };
    expect(await code(setup({ flag: false }).settings.AGENT_SET_SHARED_SCOPES(wider))).toBe('NOT_AVAILABLE');
    expect(await code(setup({ on: false }).settings.AGENT_SET_SHARED_SCOPES(wider))).toBe('NOT_ENABLED');
    expect(await code(setup({ walletId: null }).settings.AGENT_SET_SHARED_SCOPES(wider))).toBe('WRONG_WALLET');
    expect(await code(setup({ unserved: 'NETWORK_NOT_ALLOWED' }).settings.AGENT_SET_SHARED_SCOPES(wider))).toBe('WRONG_WALLET');
    expect(await code(setup({ proposalsFlag: false }).settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { ...FIRST, propose: true } }))).toBe('NOT_AVAILABLE');
    expect(await code(setup({ proposalsFlag: false }).settings.AGENT_SET_SHARED_SCOPES(wider))).toBe('none');
    for (const scopes of [undefined, null, { sign: true }, { ...FIRST, sign: true }, { ...FIRST, history: 'yes' }]) {
      expect(await code(setup().settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes }))).toBe('BAD_REQUEST');
    }
    // Nothing was stored by a refused change.
    const t = setup({ flag: false });
    await code(t.settings.AGENT_SET_SHARED_SCOPES(wider));
    expect(await t.pairings.sharedScopes(7)).toEqual(FIRST);
  });

  // The message names the wallet whose settings the page showed, as the limits do: a save that was
  // on its way while another window switched wallets must not write the other wallet's set.
  it('changes the permissions for all apps only for the wallet the page named', async () => {
    const t = setup();
    expect(await code(t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 8, scopes: { history: true } }))).toBe('WRONG_WALLET');
    expect(await code(t.settings.AGENT_SET_SHARED_SCOPES({ scopes: { history: true } }))).toBe('WRONG_WALLET');
    expect(await code(t.settings.AGENT_SET_SHARED_SCOPES({ walletId: '7', scopes: { history: true } } as never))).toBe('WRONG_WALLET');
    expect(await t.pairings.sharedScopes(7)).toEqual(FIRST);
    expect(await code(t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { history: true } }))).toBe('none');
    expect((await t.pairings.sharedScopes(7)).history).toBe(true);
  });

  it('takes a permission from all apps while an app that follows them lacks one that cannot be given now', async () => {
    const t = setup();
    await t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { propose: true } });
    t.state.proposalsFlag = false;
    const app = await pair(t);
    expect(app.scopes).toMatchObject({ propose: false, staking: true });
    t.state.flag = false;
    t.state.on = false;
    expect(await code(t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { staking: false } }))).toBe('none');
    expect((await t.pairings.get(app.id))?.scopes).toMatchObject({ staking: false, propose: false });
    expect((await t.pairings.sharedScopes(7))).toMatchObject({ staking: false, propose: true });
  });

  it('takes from all apps with the flag and the switch off, and ends what an app asked under a permission it lost', async () => {
    const t = setup();
    const follower = await pair(t);
    await t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { ...FIRST, propose: true } });
    expect(t.cancelProposals).not.toHaveBeenCalled();
    t.state.flag = false;
    t.state.on = false;
    expect(await code(t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { ...FIRST, balance: false } }))).toBe('none');
    expect((await t.pairings.get(follower.id))?.scopes).toMatchObject({ propose: false, balance: false });
    expect(t.cancelProposals).toHaveBeenCalledWith(follower.id);
  });

  it('puts an app back on the permissions for all apps when asked, under the rules of giving it more', async () => {
    const t = setup();
    const app = await pair(t);
    await t.settings.AGENT_SET_SCOPES({ id: app.id, scopes: { balance: false, propose: true } });
    await t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { ...FIRST, history: true } });
    // From another wallet nothing is given: joining would give it `balance` and `history`.
    t.state.walletId = 8;
    expect(await code(t.settings.AGENT_SET_SCOPES({ id: app.id, shared: true }))).toBe('WRONG_WALLET');
    t.state.walletId = 7;
    const answer = await t.settings.AGENT_SET_SCOPES({ id: app.id, shared: true }) as { pairing: { shared: boolean; scopes: Record<string, boolean> } };
    expect(answer.pairing).toMatchObject({ shared: true, scopes: { balance: true, history: true, propose: false } });
    // It lost the payment permission by joining: what it asked under it is over.
    expect(t.cancelProposals).toHaveBeenCalledWith(app.id);
    expect(await code(t.settings.AGENT_SET_SCOPES({ id: app.id, shared: 'yes' }))).toBe('BAD_REQUEST');
  });

  it('starts a new app without a permission for all apps that cannot be given now, and it still follows', async () => {
    const t = setup();
    await t.settings.AGENT_SET_SHARED_SCOPES({ walletId: 7, scopes: { ...FIRST, propose: true, history: true } });
    t.state.proposalsFlag = false;
    expect(await pair(t)).toMatchObject({ shared: true, scopes: { propose: false, history: true } });
  });

  it('drops what was kept for pairings that are gone before a new one is made, and what a removed one had of its own', async () => {
    const t = setup();
    const first = await pair(t);
    expect(t.keepProposalSettings).toHaveBeenLastCalledWith([]);
    const second = await pair(t);
    expect(t.keepProposalSettings).toHaveBeenLastCalledWith([first.id]);
    await t.settings.AGENT_REMOVE_PAIRING({ id: second.id });
    expect(t.forgetProposalSettings).toHaveBeenCalledWith(second.id);
  });

  it('takes one app\'s own payment settings only for a pairing of the open wallet', async () => {
    const t = setup();
    const app = await pair(t);
    const ask = { walletId: 7, action: 'limits', pairingId: app.id, limits: null };
    expect(await t.settings.AGENT_PROPOSALS(ask)).toEqual({ asked: 'limits' });
    expect(t.proposals).toHaveBeenLastCalledWith(ask);
    for (const pairingId of ['00000000', '../7', 7, null]) {
      expect(await code(t.settings.AGENT_PROPOSALS({ ...ask, pairingId }))).toBe('BAD_REQUEST');
    }
    // A pairing of the wallet that had this id before is not this wallet's app.
    t.state.key = OTHER_KEY;
    expect(await code(t.settings.AGENT_PROPOSALS(ask))).toBe('BAD_REQUEST');
    expect(t.proposals).toHaveBeenCalledTimes(1);
  });
});
