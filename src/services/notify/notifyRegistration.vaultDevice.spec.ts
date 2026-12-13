import { describe, expect, it } from 'vitest';
import { NotifyError, type NotifyClient } from './notifyClient';
import { alertsOn, findableOn } from './notifyLinks';
import { createNotifyStore, memoryNotifyStorage } from './notifyStore';
import { VAULT_INVITES_CAP, createNotifyRegistration, type PushManagerLike, type PushSubscriptionLike } from './notifyRegistration';
import type { DeviceBody, DeviceView, NotifyConfig, WalletLinkBody, WalletPrefs, WalletPrefsWrite } from './notifyTypes';

// GeroVault invitations do not depend on browser alerts (second preprod run, PR 1778): an inviter
// whose device had alerts off kept a device row from before invite keys existed, never re-PUT it,
// and gero-sync refused every cosigner's answer (422 invalid_field "wraps"). The device's key now
// goes to gero-sync whatever the alerts switch says, and a wallet can be listed for cosigners
// (findable by address) without getting alerts.

const CONFIG: NotifyConfig = {
  protocol: 1, protocols: [1], minClientProtocol: 1, enabled: true, vapidPublicKey: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  vapidKid: 'v1', categories: ['funds'], securityCategories: ['remoteSigning'], networks: ['cardano-preprod'],
  servedCategories: { webpush: { 'cardano-preprod': ['funds'] } }, limits: { walletsPerDevice: 20, devicesPerWallet: 50, paymentCredsPerLink: 200, paymentCredsPerWallet: 200 }, serverTime: 0,
};
const ENDPOINT = 'https://push.example.net/push/ep1';
const KEY = 'ab'.repeat(32);
const STAKE = 'stake_test1uqfu74w3wh4gfzu8m6e7j987h4lq9r3t7ef5gaw497uu85qsqfy27';
const prefs = (muted: boolean): WalletPrefs => ({ synced: { categoriesOff: [], typesOff: [], showAmounts: false, minReceiveLovelace: 1_000_000, updatedAt: null }, device: { muted } });

interface Server {
  device: { body: DeviceBody | null; inviteKey: string | null } | null;
  links: Map<string, WalletLinkBody>;
  muted: Map<string, boolean>;
}

function machine(opts: { server?: Partial<Server>; key?: () => Promise<string | null>; proof?: boolean } = {}) {
  const server: Server = { device: null, links: new Map(), muted: new Map(), ...opts.server };
  const puts: DeviceBody[] = [];
  const view = (): DeviceView => ({
    deviceId: 'dev',
    target: { transport: server.device?.body?.transport ?? 'none', status: server.device?.body?.transport === 'webpush' ? 'active' : 'none' },
    wallets: [...server.links.keys()].map((walletTag) => ({ walletTag, network: 'cardano-preprod' })) as DeviceView['wallets'],
    servedCategories: {}, reassertAfterMs: 604_800_000, serverTime: 0,
    inviteKey: server.device?.inviteKey ?? null,
  });
  const client: NotifyClient = {
    async getConfig() { return CONFIG; },
    async getDevice() { if (!server.device) throw new NotifyError(401, 'device_unknown'); return view(); },
    // gero-sync: a body without `inviteKey` leaves the device with none.
    async putDevice(body) { puts.push(body); server.device = { body, inviteKey: body.inviteKey ?? null }; return { ...view(), created: true }; },
    async deleteDevice() { server.device = null; },
    async putWallet(tag, body) {
      server.links.set(tag, body);
      return { walletTag: tag, prefs: prefs(server.muted.get(tag) ?? false), servedCategories: {}, credentialCoverage: { walletTruncated: 0 } } as never;
    },
    async deleteWallet(tag) { server.links.delete(tag); server.muted.delete(tag); },
    async getPrefs() { return prefs(false); },
    async putPrefs(tag: string, write: WalletPrefsWrite) { const m = write.device?.muted ?? false; server.muted.set(tag, m); return prefs(m); },
    async watchOrders() { return { watching: 0 }; },
    async watchListings() { return { watching: 0 }; },
    async clockOffsetMs() { return 0; },
  };
  let current: PushSubscriptionLike | null = null;
  const pm: PushManagerLike = {
    getSubscription: async () => current,
    subscribe: async () => {
      current = { endpoint: ENDPOINT, expirationTime: null, toJSON: () => ({ endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => { current = null; return true; } };
      return current;
    },
  };
  let proofCached = opts.proof ?? false;
  const store = createNotifyStore(memoryNotifyStorage());
  const reg = createNotifyRegistration({
    client, store,
    identity: async () => ({ deviceId: 'dev', pubKeyHex: 'd75a' }),
    pushManager: () => pm, appVersion: () => '2.9.0', locale: async () => 'us',
    wallets: async () => [{ id: 7, chain: 'Cardano', network: 'Preprod', type: 'Normal' }],
    logged: () => ({ id: 7, chain: 'Cardano', network: 'Preprod', type: 'Normal', stakeAddress: STAKE, derivePaymentCredentials: () => ['11'.repeat(28)] }),
    loadProof: async () => (proofCached ? ({ sig: 'proof' } as never) : null),
    produceProof: async (auth) => { proofCached = auth.password === 'right'; return proofCached; },
    inviteKey: opts.key ?? (async () => KEY),
    now: () => 1_790_553_600_000, random: (n) => new Uint8Array(n).fill(1),
  });
  return { reg, store, server, puts };
}

describe('vault invitations with browser alerts off', () => {
  it('a device row from before invite keys gets this device\'s key, with no push target', async () => {
    const m = machine({ server: { device: { body: null, inviteKey: null } } });
    expect((await m.store.getDevice()).browserEnabled).toBe(false);
    expect(await m.reg.ensureVaultDevice()).toBe('ready');
    expect(m.server.device?.inviteKey).toBe(KEY);
    expect(m.puts.at(-1)).toMatchObject({ transport: 'none', inviteKey: KEY, caps: [VAULT_INVITES_CAP] });
    expect(m.puts.at(-1)?.webpush).toBeUndefined();
    expect((await m.store.getDevice()).vaultDevice).toBe('ready');
  });

  it('a device gero-sync does not know is registered for invitations only', async () => {
    const m = machine();
    expect(await m.reg.ensureVaultDevice()).toBe('ready');
    expect(m.puts).toHaveLength(1);
    expect(m.server.device).toMatchObject({ inviteKey: KEY, body: { transport: 'none' } });
  });

  it('sends nothing when gero-sync already holds the key', async () => {
    const m = machine({ server: { device: { body: null, inviteKey: KEY } } });
    expect(await m.reg.ensureVaultDevice()).toBe('ready');
    expect(m.puts).toHaveLength(0);
  });

  it('every worker start puts back a key gero-sync lost, alerts still off', async () => {
    const m = machine();
    await m.reg.ensureVaultDevice();
    m.server.device = { body: null, inviteKey: null };
    expect(await m.reg.reassert('start')).toBe('opted_out');
    expect(m.server.device?.inviteKey).toBe(KEY);
  });

  it('a device that never used vault invitations stays unregistered while alerts are off', async () => {
    const m = machine();
    expect(await m.reg.reassert('start')).toBe('opted_out');
    expect(m.puts).toHaveLength(0);
    expect(m.server.device).toBeNull();
  });

  it('a key that cannot be read sends nothing, so the key gero-sync holds stays', async () => {
    const m = machine({ server: { device: { body: null, inviteKey: null } }, key: async () => { throw new Error('private store unreadable'); } });
    expect(await m.reg.ensureVaultDevice()).toBe('error');
    expect(m.puts).toHaveLength(0);
    expect((await m.store.getDevice()).vaultDevice).toBe('failed');
  });

  it('where vault invitations are not available there is nothing to set up', async () => {
    const m = machine({ key: async () => null });
    expect(await m.reg.ensureVaultDevice()).toBe('unavailable');
    expect(m.puts).toHaveLength(0);
  });
});

describe('vault invitations with browser alerts on', () => {
  it('a re-assertion re-sends the key when gero-sync holds another one, though nothing else changed', async () => {
    const m = machine();
    expect(await m.reg.setBrowserEnabled(true)).toBe('ok');
    const before = m.puts.length;
    await m.reg.reassert('start');
    expect(m.puts).toHaveLength(before);
    m.server.device = { ...m.server.device!, inviteKey: 'cd'.repeat(32) };
    await m.reg.reassert('start');
    expect(m.puts).toHaveLength(before + 1);
    expect(m.server.device?.inviteKey).toBe(KEY);
    expect(m.puts.at(-1)?.transport).toBe('webpush');
  });

  it('ensuring the key keeps the push target', async () => {
    const m = machine();
    await m.reg.setBrowserEnabled(true);
    m.server.device = { ...m.server.device!, inviteKey: null };
    expect(await m.reg.ensureVaultDevice()).toBe('ready');
    expect(m.puts.at(-1)).toMatchObject({ transport: 'webpush', inviteKey: KEY });
  });
});

describe('findable by address, apart from alerts', () => {
  const tagOf = (m: ReturnType<typeof machine>) => [...m.server.links.keys()][0];

  it('asks for the wallet proof, then lists the wallet with a muted link and no alerts', async () => {
    const m = machine();
    expect(await m.reg.setVaultFindable(true)).toBe('needs_auth');
    expect(m.server.links.size).toBe(0);
    expect(await m.reg.setVaultFindable(true, { password: 'right' })).toBe('ok');
    expect(m.server.links.size).toBe(1);
    expect(m.server.muted.get(tagOf(m))).toBe(true);
    expect(m.server.device?.inviteKey).toBe(KEY);
    const w = await m.store.getWallet(7);
    expect(findableOn(w)).toBe(true);
    expect(alertsOn(w)).toBe(false);
    expect((await m.store.getDevice()).browserEnabled).toBe(false);
  });

  it('turning alerts on for that wallet unmutes the same link', async () => {
    const m = machine({ proof: true });
    await m.reg.setVaultFindable(true);
    const tag = tagOf(m);
    expect(await m.reg.enableWallet()).toBe('ok');
    expect(m.server.links.size).toBe(1);
    expect(tagOf(m)).toBe(tag);
    expect(m.server.muted.get(tag)).toBe(false);
    expect(alertsOn(await m.store.getWallet(7))).toBe(true);
  });

  it('turning alerts off keeps a findable wallet listed, muted', async () => {
    const m = machine({ proof: true });
    await m.reg.enableWallet();
    await m.reg.setVaultFindable(true);
    await m.reg.disableWallet(7);
    expect(m.server.links.size).toBe(1);
    expect(m.server.muted.get(tagOf(m))).toBe(true);
    const w = await m.store.getWallet(7);
    expect(alertsOn(w)).toBe(false);
    expect(findableOn(w)).toBe(true);
  });

  it('turning alerts off for a wallet nobody may find removes its link, as before', async () => {
    const m = machine({ proof: true });
    await m.reg.enableWallet();
    await m.reg.disableWallet(7);
    expect(m.server.links.size).toBe(0);
    expect(await m.store.getWallet(7)).toBeFalsy();
  });

  it('findable off removes a link kept only for invitations, and keeps one alerts still use', async () => {
    const m = machine({ proof: true });
    await m.reg.setVaultFindable(true);
    expect(await m.reg.setVaultFindable(false)).toBe('off');
    expect(m.server.links.size).toBe(0);

    await m.reg.enableWallet();
    await m.reg.setVaultFindable(true);
    expect(await m.reg.setVaultFindable(false)).toBe('off');
    expect(m.server.links.size).toBe(1);
    expect(alertsOn(await m.store.getWallet(7))).toBe(true);
  });

  it('is not offered on a device gero-sync cannot reach with the key', async () => {
    const m = machine({ proof: true, key: async () => null });
    expect(await m.reg.setVaultFindable(true)).toBe('device_not_ready');
    expect(m.server.links.size).toBe(0);
  });
});
