// The connector end to end inside the worker: the real settings handlers, bridge, pairing store
// and private-store adapter over an in-memory IndexedDB, with the transport, the popup and the
// page's messaging replaced. Each test is a fault a review of the first version reproduced.
// No Chrome profile, network or real wallet is used.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import type { Cardano } from '@cardano-sdk/core';
import { createTestVuetify } from '@test/helpers/vuetify';
import type { AgentBridgeMessage } from '@/chrome/agentBridgeMessages';
import type { AgentBridge } from '@/chrome/agentBridge/bridge';
import type { PairingStore } from '@/chrome/agentBridge/pairings';
import { AGENT_MAX_FRAME_CHARS } from '@/chrome/agentBridge/config';
import { fromHex, sealFrame } from '@/chrome/agentBridge/protocol';
import { agentBridgeHandler, startAgentBridge } from '@/chrome/agentBridge/service';
import { unconfirmedFundsOf } from '@/chrome/utxoProofGate';
import { Blockchain, Network } from '@/models/types';
import { swapAxiosInstance } from '@/api/nexus-swap.api';
import AgentDashboard from '@/modules/dashboard/agentAccess/AgentDashboard.vue';
import AgentAccessSettingsRow from '@/modules/dashboard/agentAccess/AgentAccessSettingsRow.vue';
import { readFeatureFlagMirror, writeFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import { getPrivate, getPrivateEntries, removePrivate, setPrivate } from '@/utils/privateStore';

const fixture = vi.hoisted(() => ({
  link: {} as { bridge: AgentBridge; pairings: PairingStore; ready?: () => boolean },
  popup: vi.fn(),
  lock: vi.fn(async (_walletId: number): Promise<boolean> => true),
  onFlag: new Map<string, (value: boolean) => void>(),
}));

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/chrome/serialization', () => ({ focusOrCreatePopup: fixture.popup }));
vi.mock('@/chrome/agentBridge/link', () => ({
  createAgentLinks(deps: typeof fixture.link) {
    fixture.link = deps;
    return { states: () => ({}), refresh: async () => undefined, restart: async () => undefined };
  },
}));
vi.mock('@/services/featureFlag.service', () => ({
  default: {
    getFlag: (key: string, fallback: unknown) => key === 'isAgentAccessEnabled' ? true : fallback,
    onFlagChange: (key: string, cb: (value: boolean) => void) => fixture.onFlag.set(key, cb),
    isReady: () => true,
  },
}));
// Stub the chart canvas in jsdom. The page reads real worker activity through its settings client.
vi.mock('lightweight-charts', () => ({
  AreaSeries: {}, ColorType: { Solid: 'solid' },
  createChart: () => ({
    addSeries: () => ({ applyOptions: vi.fn(), setData: vi.fn() }),
    applyOptions: vi.fn(), subscribeCrosshairMove: vi.fn(), timeScale: () => ({ fitContent: vi.fn() }), remove: vi.fn(),
  }),
}));
vi.mock('@/shared/components/InfoTooltip.vue', () => ({ default: { template: '<span />' } }));
vi.mock('@/shared/components/ToggleSwitch.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));
vi.mock('@/chrome/messaging', () => ({
  Messaging: {
    sendToBackgroundFromOptions: async (req: { method: AgentBridgeMessage; data: object }) =>
      ({ data: await settings(req.method, req.data) }),
  },
}));

async function settings(method: AgentBridgeMessage, data: object = {}) {
  let reply: Record<string, unknown> = {};
  await agentBridgeHandler(method)({ id: 'test', data }, r => { reply = r.data; });
  return reply;
}

async function pair() {
  const result = await settings('AGENT_PAIR_START');
  expect(result['success']).toBe(true);
  const { pairing: { id } } = result['result'] as { pairing: { id: string } };
  const { bridge, pairings } = fixture.link;
  const key = fromHex((await pairings.get(id))!.keyHex);
  const conn = bridge.openSession(id);
  let seq = 0;
  async function call(m: string, a?: unknown) {
    const outcome = await bridge.handle(conn, sealFrame(key, 'a2w', id, conn.id, ++seq, { m, a }));
    if ('close' in outcome) throw new Error(outcome.close);
    return JSON.parse(outcome.reply.body);
  }
  return { id, call };
}

beforeEach(async () => {
  vi.stubGlobal('chrome', {
    runtime: { id: 'test', getURL: (url: string) => url },
    windows: { onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
    alarms: { onAlarm: { addListener: vi.fn() } },
  });
  fixture.popup.mockReset();
  fixture.lock.mockClear();
  startAgentBridge({ lock: fixture.lock, sessionChecked: Promise.resolve(true) });
  Object.assign(walletStore, {
    loggedWallet: { id: 7, chain: Blockchain.CARDANO, network: Network.PREPROD, name: 'Test', publicKey: 'aa'.repeat(64) },
    isLocked: false, isSyncing: false, account: null, tokens: {}, transactions: [], utxos: [],
    unconfirmedFunds: { count: 0, lovelace: '0', units: [] },
  });
  featureFlagsStore.state.flags.isAgentAccessEnabled = true;
  await writeFeatureFlagMirror({ isAgentAccessEnabled: true });
  expect(await settings('AGENT_SET_ENABLED', { enabled: true })).toMatchObject({ success: true });
});

afterEach(async () => {
  for (const [key] of await getPrivateEntries('agentPairing:')) {
    await settings('AGENT_REMOVE_PAIRING', { id: key.slice('agentPairing:'.length) });
  }
  await removePrivate('agentAccess:enabled');
  await removePrivate('featureFlags');
  vi.unstubAllGlobals();
});

it('keeps the owner checkout private and hides both new tools until explicitly granted', async () => {
  const { id, call } = await pair();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const method of ['find_market_assets', 'compare_swap_quotes', 'get_x402_status']) {
    expect(await call(method)).toMatchObject({ code: 'SCOPE_DENIED' });
  }
  await settings('AGENT_SET_SCOPES', { id, scopes: { x402: true } });
  expect(await call('get_x402_status')).toEqual({ ok: true, result: {
    network: 'cardano:preprod', asset: 'lovelace', offer: null, latestPayment: null,
  } });
  expect(await call('get_x402_status', { url: 'https://injected.example/' })).toMatchObject({ code: 'BAD_REQUEST' });
  expect(await call('redeem')).toMatchObject({ code: 'UNKNOWN_METHOD' });
  const request = { walletId: 7, action: 'inspect', url: 'https://merchant.example/' };
  expect(await settings('AGENT_RESEARCH', { ...request, walletId: 8 })).toMatchObject({ success: false });
  await writeFeatureFlagMirror({ isAgentAccessEnabled: false });
  expect(await settings('AGENT_RESEARCH', request)).toMatchObject({ success: false });
  expect(await call('get_x402_status')).toMatchObject({ code: 'NOT_ENABLED' });
  expect(fetch).not.toHaveBeenCalled();
});

it('discards a market response if the pairing loses permission in flight', async () => {
  const { id, call } = await pair();
  await settings('AGENT_SET_SCOPES', { id, scopes: { trading: true } });
  const query = { tokenIn: 'lovelace', tokenOut: 'ab'.repeat(28), amounts: ['1000000'] };
  const quote = vi.spyOn(swapAxiosInstance, 'post').mockImplementationOnce(async () => {
    await settings('AGENT_SET_SCOPES', { id, scopes: { trading: false } });
    return { data: '{"routes":[]}' };
  });
  try {
    expect(await call('compare_swap_quotes', { ...query, senderAddress: 'forbidden' })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await call('compare_swap_quotes', query)).toMatchObject({ code: 'SCOPE_DENIED' });
    expect(quote).toHaveBeenCalledTimes(1);
  } finally {
    quote.mockRestore();
  }
});

it('keeps a pairing removed when its first use overlaps Remove', async () => {
  const { id } = await pair();
  const [, removed] = await Promise.all([
    fixture.link.pairings.markUsed(id),
    settings('AGENT_REMOVE_PAIRING', { id }),
  ]);
  expect(removed).toMatchObject({ success: true });
  expect((await fixture.link.pairings.list()).map(p => p.id)).not.toContain(id);
});

it('keeps a revoked scope off when a usage timestamp is written concurrently', async () => {
  const { id } = await pair();
  const [updated] = await Promise.all([
    settings('AGENT_SET_SCOPES', { id, scopes: { balance: false } }),
    fixture.link.pairings.markUsed(id),
  ]);
  expect(updated).toMatchObject({ success: true });
  expect((await fixture.link.pairings.get(id))?.scopes.balance).toBe(false);
});

it('mirrors a live agent flag change without a page reload', async () => {
  featureFlagsStore.loadFlags();
  featureFlagsStore.subscribeToFlagChanges();
  expect((await readFeatureFlagMirror())['isAgentAccessEnabled']).toBe(true);
  fixture.onFlag.get('isAgentAccessEnabled')!(false);
  expect(featureFlagsStore.isAgentAccessEnabled()).toBe(false);
  await vi.waitFor(async () => expect((await readFeatureFlagMirror())['isAgentAccessEnabled']).toBe(false));
});

it('tells the worker to read its gates again once a flag change is in the mirror, both ways', async () => {
  const sent: { method?: string; mirrored?: unknown }[] = [];
  const chromeStub = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome;
  chromeStub.runtime['sendMessage'] = (message: { method?: string }) => {
    // The mirror already holds the new value when the worker is told.
    void readFeatureFlagMirror().then(mirror => sent.push({ method: message.method, mirrored: mirror['isAgentAccessEnabled'] }));
  };
  featureFlagsStore.loadFlags();
  featureFlagsStore.subscribeToFlagChanges();
  fixture.onFlag.get('isAgentAccessEnabled')!(false);
  await vi.waitFor(() => expect(sent.at(-1)).toEqual({ method: 'AGENT_REFRESH', mirrored: false }));
  fixture.onFlag.get('isAgentAccessEnabled')!(true);
  await vi.waitFor(() => expect(sent.at(-1)).toEqual({ method: 'AGENT_REFRESH', mirrored: true }));
  // Another flag changing writes the mirror again, but says nothing new about this one.
  const count = sent.length;
  fixture.onFlag.get('isVaultsKeystoneEnabled')?.(true);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(sent).toHaveLength(count);
});

it('does not grant history for wallet 7 while wallet 8 is selected', async () => {
  const { id } = await pair();
  walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 8 };
  await settings('AGENT_SET_SCOPES', { id, scopes: { history: true } });
  expect((await fixture.link.pairings.get(id))?.scopes.history).toBe(false);
});

it('does not count a contradicted output as held ADA', async () => {
  const { call } = await pair();
  const utxo = (coins: bigint) => [{}, { value: { coins } }] as unknown as Cardano.Utxo;
  const proven = utxo(2_000_000n);
  const confirming = utxo(3_000_000n);
  const refused = utxo(900_000_000n);
  walletStore.utxos = [proven, confirming];
  walletStore.unconfirmedFunds = unconfirmedFundsOf([refused], [confirming], 1234);
  const response = await call('get_balance');
  expect(response.ok).toBe(true);
  const { spendableLovelace, lockedLovelace } = response.result;
  const held = Object.values<string>(lockedLovelace).reduce((sum, part) => sum + BigInt(part), BigInt(spendableLovelace));
  expect(held).toBe(5_000_000n);
});

// A PassKey wallet takes the highest id plus one (`getNextWalletId`), so the id of a deleted
// wallet comes back. A pairing is for the wallet it was made with, not for whoever holds its id.
it('gives a wallet that took a deleted wallet\'s id nothing of the old pairing', async () => {
  const { call } = await pair();
  expect(await call('get_balance')).toMatchObject({ ok: true });
  walletStore.loggedWallet = { ...walletStore.loggedWallet, publicKey: 'bb'.repeat(64), name: 'Created later' };
  expect(await call('get_balance')).toEqual({ ok: false, code: 'WALLET_NOT_ALLOWED' });
  expect(await call('wallet_status')).toEqual({ ok: true, result: { wallet: { allowed: false, locked: false, reason: 'WALLET_NOT_ALLOWED' } } });
  // Agentic Wallet on the new wallet lists nothing of the old one, and the old pairing is gone.
  expect(await settings('AGENT_STATUS')).toMatchObject({ result: { pairings: [] } });
  expect(await getPrivateEntries('agentPairing:')).toEqual([]);
});

it('removes every connector record of a wallet that is being deleted', async () => {
  const { call } = await pair();
  expect(await call('get_balance')).toMatchObject({ ok: true });
  expect(await settings('AGENT_RESEARCH', { walletId: 7, action: 'limit', limit: '5000000' })).toMatchObject({ success: true });
  await setPrivate('agentAccess:purchase:7', { txId: 'ab'.repeat(32), merchant: 'merchant.example', amount: '1', fee: '1', at: 1, state: 'settled' });
  expect(await settings('AGENT_WALLET_REMOVED', { walletId: 7 })).toMatchObject({ success: true });
  for (const prefix of ['agentPairing:', 'agentActivity:', 'agentAccess:purchase']) {
    expect(await getPrivateEntries(prefix)).toEqual([]);
  }
  await expect(call('get_balance')).rejects.toThrow('UNKNOWN_PAIRING');
});

it('revokes a pairing even if the deletion message is lost and the same account returns with the same id', async () => {
  const { deleteWallet, getDb, getNextWalletId } = await import('@/db/gero-db');
  const db = await getDb();
  const wallet = { ...walletStore.loggedWallet, id: await getNextWalletId() };
  await db.table('wallets').add(wallet);
  walletStore.loggedWallet = wallet;
  const { call, id } = await pair();
  expect(await call('get_balance')).toMatchObject({ ok: true });
  expect(await getPrivate('agentActivity:' + id)).toBeDefined();
  await setPrivate('agentAccess:lock', { walletId: wallet.id });

  // Only the database sees the deletion. A PassKey restore picks the same id and account key.
  walletStore.loggedWallet = null;
  await deleteWallet(wallet.id);
  expect(await getNextWalletId()).toBe(wallet.id);
  await db.table('wallets').add(wallet);
  walletStore.loggedWallet = wallet;
  expect(await settings('AGENT_STATUS')).toMatchObject({ result: { pairings: [] } });
  await expect(call('get_balance')).rejects.toThrow('UNKNOWN_PAIRING');
  expect(await getPrivate('agentActivity:' + id)).toBeUndefined();
  expect(await getPrivate('agentAccess:lock')).toBeUndefined();
  walletStore.loggedWallet = null;
  await deleteWallet(wallet.id);
});

it('does not issue a pairing on a network the registry does not serve', async () => {
  walletStore.loggedWallet = { ...walletStore.loggedWallet, network: Network.TESTNET };
  expect(await settings('AGENT_PAIR_START')).toMatchObject({ success: false, error: 'NETWORK_NOT_ALLOWED' });
});

it('pairs a Mainnet wallet and answers its reads', async () => {
  walletStore.loggedWallet = { ...walletStore.loggedWallet, network: Network.MAINNET };
  expect(await settings('AGENT_STATUS')).toMatchObject({ result: { canPair: true, networks: [Network.MAINNET, Network.PREPROD, Network.PREVIEW] } });
  const { call } = await pair();
  expect(await call('wallet_status')).toMatchObject({ result: { wallet: { allowed: true, network: Network.MAINNET } } });
  expect(await call('get_balance')).toMatchObject({ ok: true });
});

// Checkout follows the wallet's network: on Mainnet the assistant reads a Mainnet status, and the
// owner's own request reaches the checkout.
it('answers the x402 status and the owner checkout of a Mainnet wallet as Mainnet\'s', async () => {
  // Paired as a Mainnet wallet from the start: a wallet does not change network.
  walletStore.loggedWallet = { ...walletStore.loggedWallet, network: Network.MAINNET };
  const { id, call } = await pair();
  await settings('AGENT_SET_SCOPES', { id, scopes: { x402: true } });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await call('get_x402_status')).toEqual({ ok: true, result: {
    network: 'cardano:mainnet', asset: 'lovelace', offer: null, latestPayment: null,
  } });
  expect(await settings('AGENT_RESEARCH', { walletId: 7, action: 'checkout' }))
    .toMatchObject({ success: true, result: { limit: null, offer: null, draft: null, receipt: null } });
  // Looking at the checkout asks no service.
  expect(fetch).not.toHaveBeenCalled();
  // The other reads of the same pairing go on.
  expect(await call('get_balance')).toMatchObject({ ok: true });
});

it('rejects lock requests for a saved pairing on an unsupported network', async () => {
  const { call } = await pair();
  walletStore.loggedWallet = { ...walletStore.loggedWallet, network: Network.TESTNET };
  const response = await call('lock_wallet');
  expect(fixture.lock).not.toHaveBeenCalled();
  expect(response).toMatchObject({ ok: false });
});

it('leaves Remove accessible when both switches are off', async () => {
  await pair();
  await settings('AGENT_SET_ENABLED', { enabled: false });
  await writeFeatureFlagMirror({ isAgentAccessEnabled: false });
  featureFlagsStore.state.flags.isAgentAccessEnabled = false;
  const row = mount(AgentAccessSettingsRow, { global: { plugins: [createTestVuetify()] } });
  try {
    await vi.waitFor(() => expect(row.text()).toContain('settings.agentAccess.title'));
    expect(row.findAll('button').some(b => b.text().includes('common.remove'))).toBe(true);
  } finally {
    row.unmount();
  }
});

it('shows the row to another chain\'s wallet only when there is a pairing to remove', async () => {
  const mounted = () => mount(AgentAccessSettingsRow, { props: { offer: false }, global: { plugins: [createTestVuetify()] } });
  const empty = mounted();
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(empty.text()).not.toContain('settings.agentAccess.title');
  } finally {
    empty.unmount();
  }
  await pair();
  walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 9, chain: Blockchain.BITCOIN };
  const row = mounted();
  try {
    await vi.waitFor(() => expect(row.text()).toContain('settings.agentAccess.title'));
    expect(row.findAll('button').some(b => b.text().includes('common.remove'))).toBe(true);
    // No pairing can be made for this wallet.
    expect(row.find('[data-test="pair"]').exists()).toBe(false);
    expect(row.text()).not.toContain('agentWallet.manage');
  } finally {
    row.unmount();
  }
});

it('shows a card of another wallet with its ticks narrowable but not widenable', async () => {
  await pair();
  walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 8 };
  const row = mount(AgentDashboard, { global: { plugins: [createTestVuetify()] } });
  try {
    await vi.waitFor(() => expect(row.findAll('input[type="checkbox"]')).toHaveLength(8));
    // balance, tokens, history, address, staking, unlock, trading, x402: the four that are off cannot be ticked.
    const disabled = row.findAll('input[type="checkbox"]').map(box => box.attributes('disabled') !== undefined);
    expect(disabled).toEqual([false, false, true, false, false, true, true, true]);
    expect(row.text()).toContain('settings.agentAccess.otherWalletHint');
    expect(row.findAll('button').some(b => b.text().includes('common.remove'))).toBe(true);
  } finally {
    row.unmount();
  }
});

it('lets the open wallet\'s own card be widened', async () => {
  await pair();
  const row = mount(AgentDashboard, { global: { plugins: [createTestVuetify()] } });
  try {
    await vi.waitFor(() => expect(row.findAll('input[type="checkbox"]')).toHaveLength(8));
    expect(row.findAll('input[type="checkbox"]').every(box => box.attributes('disabled') === undefined)).toBe(true);
    expect(row.text()).not.toContain('settings.agentAccess.otherWalletHint');
  } finally {
    row.unmount();
  }
});

it('shows real bridge outcomes and writes permission changes back to the paired wallet', async () => {
  const { call } = await pair();
  expect(await call('wallet_status')).toMatchObject({ ok: true });
  expect(await call('list_transactions')).toMatchObject({ code: 'SCOPE_DENIED' });
  const page = mount(AgentDashboard, { global: { plugins: [createTestVuetify()] } });
  try {
    await vi.waitFor(() => expect(page.get('.portfolio-amount').text()).toBe('2'));
    expect(page.get('.recent').text()).toContain('list_transactions');
    expect(page.get('.recent').text()).toContain('agentWallet.result.blocked');
    expect(page.get('.recent').text()).toContain('wallet_status');
    expect(page.findAll('.stat strong').map(node => node.text())).toEqual(['50%', '1', '0']);
    const history = page.findAll('.v-checkbox').find(box => box.text().includes('scope.history'))!;
    await history.get('input').setValue(true);
    await vi.waitFor(() => expect((history.get('input').element as HTMLInputElement).checked).toBe(true));
    expect(await call('list_transactions')).toMatchObject({ ok: true });
  } finally {
    page.unmount();
  }
});

it.each([{ pool_id: 'pool1abc' }, { active: false, drep_id: 'drep1abc' }])(
  'recognizes stake registration from delegation %o', async account => {
    const { call } = await pair();
    Object.assign(walletStore, { account });
    expect(await call('get_staking')).toMatchObject({ ok: true, result: { registered: true } });
  },
);

it('fits a 500-token answer within the companion protocol limit', async () => {
  const { call } = await pair();
  walletStore.tokens = Object.fromEntries(Array.from({ length: 500 }, (_, i) => {
    const unit = i.toString(16).padStart(64, '0');
    return [unit, { unit, name: 'Token' + i, quantity: 10000n, metadata: { ticker: 'TKN', decimals: 2 } }];
  }));
  const reply = await call('list_tokens');
  expect(reply.ok).toBe(true);
  expect(JSON.stringify(reply).length).toBeLessThanOrEqual(AGENT_MAX_FRAME_CHARS);
  expect(reply.result.truncated).toBe(true);
});

it('fits history within the protocol limit and resumes at the first omitted transaction', async () => {
  const { id, call } = await pair();
  await settings('AGENT_SET_SCOPES', { id, scopes: { history: true } });
  walletStore.transactions = Array.from({ length: 50 }, (_, i) => ({
    tx_hash: i.toString(16).padStart(64, '0'), tx_timestamp: 1700123456, ada: 1000000n,
    assets: Array.from({ length: 15 }, (_, j) => ({ unit: j.toString(16).padStart(64, 'a'), quantity: 12n })),
  }));
  const reply = await call('list_transactions');
  expect(reply.ok).toBe(true);
  expect(JSON.stringify(reply).length).toBeLessThanOrEqual(AGENT_MAX_FRAME_CHARS);
  expect(reply.result.transactions.length).toBeGreaterThan(0);
  expect(reply.result.nextCursor).toBe(String(reply.result.transactions.length));
});

it('reserves the shared prompt while the first login window is opening', async () => {
  const first = await pair();
  const second = await pair();
  for (const { id } of [first, second]) {
    await settings('AGENT_SET_SCOPES', { id, scopes: { unlock: true } });
  }
  walletStore.isLocked = true;
  let finish!: () => void;
  const opening = new Promise<void>(resolve => { finish = resolve; });
  fixture.popup.mockImplementation(async () => { await opening; return { windowId: 8 }; });
  const one = first.call('request_unlock');
  await vi.waitFor(() => expect(fixture.popup).toHaveBeenCalledTimes(1));
  const two = second.call('request_unlock');
  // Let the second request either return UNLOCK_PENDING or reach the shared window factory.
  let answered = false;
  void two.then(() => { answered = true; });
  try {
    await vi.waitFor(() => expect(answered || fixture.popup.mock.calls.length > 1).toBe(true));
  } finally {
    finish();
  }
  const [, response] = await Promise.all([one, two]);
  expect(fixture.popup).toHaveBeenCalledTimes(1);
  expect(response).toEqual({ ok: false, code: 'UNLOCK_PENDING' });
});

it.each(['switch', 'flag', 'other wallet', 'locked'])(
  'keeps balance revoked if an overlapping enable would be refused (%s)',
  async (reason) => {
    const { id } = await pair();
    if (reason === 'switch') {
      expect(await settings('AGENT_SET_ENABLED', { enabled: false })).toMatchObject({ success: true });
    }
    if (reason === 'flag') await writeFeatureFlagMirror({ isAgentAccessEnabled: false });
    if (reason === 'other wallet') walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 8 };
    if (reason === 'locked') walletStore.isLocked = true;
    const change = (balance: boolean) => settings('AGENT_SET_SCOPES', { id, scopes: { balance } });
    const [revocation] = await Promise.all([change(false), change(true)]);
    expect(revocation).toMatchObject({ success: true });
    const saved = (await fixture.link.pairings.get(id))?.scopes.balance;

    // Control for the same two requests with no overlap.
    expect(await change(false)).toMatchObject({ success: true });
    expect(await change(true)).toMatchObject({ success: false });
    expect(saved).toBe(false);
  },
);

// Keep the actual IDB write and control just the timing of the wallet change.
const afterLockNote = vi.hoisted(() => vi.fn());
vi.mock('@/utils/privateStore', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/utils/privateStore')>();
  return {
    ...original,
    async setPrivate(key: string, value: unknown) {
      await original.setPrivate(key, value);
      if (key === 'agentAccess:lock') afterLockNote();
    },
  };
});

it('aborts lock_wallet when the active wallet changes during the lock note write', async () => {
  const { call } = await pair();
  const locked: number[] = [];
  fixture.lock.mockImplementationOnce(async () => {
    locked.push(walletStore.loggedWallet!.id);
    walletStore.isLocked = true;
    return true;
  });
  afterLockNote.mockImplementationOnce(() => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 8, network: Network.MAINNET };
  });
  try {
    const reply = await call('lock_wallet');
    expect(locked).toEqual([]);
    expect(reply).toEqual({ ok: false, code: 'WALLET_NOT_ALLOWED' });
    // No note is left of a lock that did not happen.
    expect(await getPrivate('agentAccess:lock')).toBeUndefined();
  } finally {
    await removePrivate('agentAccess:lock');
    fixture.lock.mockReset();
    afterLockNote.mockReset();
  }
});

it('includes every transaction asset or explicitly marks an incomplete asset list', async () => {
  const { id, call } = await pair();
  expect(await settings('AGENT_SET_SCOPES', { id, scopes: { history: true } })).toMatchObject({ success: true });
  const assets = Array.from({ length: 51 }, (_, index) => ({
    unit: index.toString(16).padStart(64, 'a'), quantity: 10n,
  }));
  walletStore.transactions = [{ tx_hash: '1'.repeat(64), tx_timestamp: 1700123456, ada: 1000000n, assets }];
  const reply = await call('list_transactions');
  expect(reply.ok).toBe(true);
  const tx = reply.result.transactions[0];
  if (tx.assetsTruncated !== true) expect(tx.assets).toHaveLength(assets.length);
});

it('allows enabling in the open Settings row when the worker flag comes back on', async () => {
  await pair();
  await settings('AGENT_SET_ENABLED', { enabled: false });
  await writeFeatureFlagMirror({ isAgentAccessEnabled: false });
  const flags = featureFlagsStore.state.flags;
  const previous = flags.isAgentAccessEnabled;
  flags.isAgentAccessEnabled = false;
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const row = mount(AgentAccessSettingsRow, { global: { plugins: [createTestVuetify()] } });
  try {
    await vi.waitFor(() => expect(row.text()).toContain('settings.agentAccess.unavailable'));
    Object.defineProperty(row.element, 'offsetParent', { value: document.body, configurable: true });
    expect(row.get('.agent-access-toggle').attributes('disabled')).toBe('true');
    await writeFeatureFlagMirror({ isAgentAccessEnabled: true });
    flags.isAgentAccessEnabled = true;
    expect(await settings('AGENT_STATUS')).toMatchObject({ result: { flag: true, enabled: false } });
    // A newly opened row sees the same worker and can be switched on.
    const fresh = mount(AgentAccessSettingsRow, { global: { plugins: [createTestVuetify()] } });
    try {
      await vi.waitFor(() => expect(fresh.text()).toContain('settings.agentAccess.switchedOff'));
      expect(fresh.get('.agent-access-toggle').attributes('disabled')).not.toBe('true');
    } finally {
      fresh.unmount();
    }
    // Allow a full status poll while the original row remains visible.
    await vi.waitFor(() => {
      expect(row.get('.agent-access-toggle').attributes('disabled')).not.toBe('true');
    }, { timeout: 3600, interval: 100 });
  } finally {
    row.unmount();
    flags.isAgentAccessEnabled = previous;
    visibility.mockRestore();
  }
}, 7000);
