// A worker start restores the wallet store from storage before it has checked that session: the
// stored wallet may be gone, on a removed network, or overdue for auto-lock (background.ts). Until
// that check is done the connector must know no wallet and dial no bridge, and a check that fails
// must leave it shut. Storage is an in-memory IndexedDB; no Chrome profile or real wallet is used.
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentBridgeMessage } from '@/chrome/agentBridgeMessages';
import type { AgentBridge } from '@/chrome/agentBridge/bridge';
import type { PairingStore } from '@/chrome/agentBridge/pairings';
import { fromHex, sealFrame } from '@/chrome/agentBridge/protocol';
import { agentBridgeHandler, assistantLockHolds, startAgentBridge } from '@/chrome/agentBridge/service';
import { isStrayLock } from '@/chrome/unlockGuards';
import { Blockchain, Network } from '@/models/types';
import { writeFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import WalletStore, { walletStore } from '@/stores/walletStore';
import { getPrivateEntries, removePrivate } from '@/utils/privateStore';

const fixture = vi.hoisted(() => ({
  link: {} as { bridge: AgentBridge; pairings: PairingStore; ready?: () => boolean },
  refresh: vi.fn(async () => undefined),
}));

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/chrome/serialization', () => ({ focusOrCreatePopup: vi.fn() }));
vi.mock('@/chrome/agentBridge/link', () => ({
  createAgentLinks(deps: typeof fixture.link) {
    fixture.link = deps;
    return { states: () => ({}), refresh: fixture.refresh, restart: async () => undefined };
  },
}));

const lock = vi.fn(async (_walletId: number): Promise<boolean> => true);
/** The worker's own lock, as far as the connector sees it. */
const locks = async () => {
  walletStore.isLocked = true;
  return true;
};

async function settings(method: AgentBridgeMessage, data: object = {}) {
  let reply: Record<string, unknown> = {};
  await agentBridgeHandler(method)({ id: 'test', data }, (response) => { reply = response.data; });
  return reply;
}

/** A pairing made while the session was checked, and a way to ask as its assistant afterwards. */
async function pairedAssistant() {
  startAgentBridge({ lock, sessionChecked: Promise.resolve(true) });
  expect(await settings('AGENT_SET_ENABLED', { enabled: true })).toMatchObject({ success: true });
  const result = await settings('AGENT_PAIR_START');
  expect(result['success']).toBe(true);
  const { pairing: { id } } = result['result'] as { pairing: { id: string } };
  const key = fromHex((await fixture.link.pairings.get(id))!.keyHex);
  let seq = 0;
  let conn = fixture.link.bridge.openSession(id);
  return {
    async call(m: string) {
      const outcome = await fixture.link.bridge.handle(conn, sealFrame(key, 'a2w', id, conn.id, ++seq, { m }));
      if ('close' in outcome) throw new Error(outcome.close);
      return JSON.parse(outcome.reply.body);
    },
    reconnect() {
      conn = fixture.link.bridge.openSession(id);
      seq = 0;
    },
  };
}

/** The next worker start: the store is as storage left it, the session check is still running. */
function restartWorker() {
  let settle!: (ok: boolean) => void;
  let fail!: (error: Error) => void;
  const sessionChecked = new Promise<boolean>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  fixture.refresh.mockClear();
  startAgentBridge({ lock, sessionChecked });
  return { settle, fail };
}

const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0));

beforeEach(async () => {
  vi.stubGlobal('chrome', {
    runtime: { id: 'test', getURL: (url: string) => url },
    windows: { onRemoved: { addListener: vi.fn(), removeListener: vi.fn() } },
    alarms: { onAlarm: { addListener: vi.fn() } },
  });
  Object.assign(walletStore, {
    loggedWallet: { id: 7, chain: Blockchain.CARDANO, network: Network.PREPROD, name: 'Test', publicKey: 'aa'.repeat(64) },
    isLocked: false, isSyncing: false, account: null, tokens: {}, transactions: [], utxos: [],
    unconfirmedFunds: { count: 0, lovelace: '0', units: [] },
  });
  await writeFeatureFlagMirror({ isAgentAccessEnabled: true });
});

afterEach(async () => {
  startAgentBridge({ lock, sessionChecked: Promise.resolve(true) });
  for (const [key] of await getPrivateEntries('agentPairing:')) {
    await settings('AGENT_REMOVE_PAIRING', { id: key.slice('agentPairing:'.length) });
  }
  await removePrivate('agentAccess:enabled');
  await removePrivate('agentAccess:lock');
  await removePrivate('featureFlags');
  lock.mockReset();
  vi.unstubAllGlobals();
});

describe('the connector and the worker start', () => {
  it('knows no wallet and dials nothing until the restored session is checked', async () => {
    const assistant = await pairedAssistant();
    expect(await assistant.call('get_balance')).toMatchObject({ ok: true });

    // The worker restarts. Storage says "wallet 7, unlocked", but its auto-lock time has passed.
    const worker = restartWorker();
    assistant.reconnect();
    await settled();
    expect(fixture.link.ready?.()).toBe(false);
    expect(fixture.refresh).not.toHaveBeenCalled();
    expect(await assistant.call('get_balance')).toEqual({ ok: false, code: 'NO_WALLET' });
    expect(await assistant.call('wallet_status')).toEqual({ ok: true, result: { wallet: null } });

    // The startup check runs: the overdue auto-lock locks the wallet, then the check is done.
    walletStore.isLocked = true;
    worker.settle(true);
    await settled();
    expect(fixture.link.ready?.()).toBe(true);
    expect(fixture.refresh).toHaveBeenCalledTimes(1);
    expect(await assistant.call('get_balance')).toEqual({ ok: false, code: 'LOCKED' });
    expect(await assistant.call('wallet_status')).toMatchObject({ ok: true, result: { wallet: { allowed: true, locked: true } } });
  });

  it.each([
    ['answers false', (worker: ReturnType<typeof restartWorker>) => worker.settle(false)],
    ['throws', (worker: ReturnType<typeof restartWorker>) => worker.fail(new Error('boot failed'))],
  ])('stays shut when the session check %s', async (_name, end) => {
    const assistant = await pairedAssistant();
    const worker = restartWorker();
    assistant.reconnect();
    end(worker);
    await settled();
    expect(fixture.link.ready?.()).toBe(false);
    expect(fixture.refresh).not.toHaveBeenCalled();
    expect(await assistant.call('get_balance')).toEqual({ ok: false, code: 'NO_WALLET' });
    expect(await settings('AGENT_PAIR_START')).toMatchObject({ success: false, error: 'NO_WALLET' });
    // What was let in can still be seen and removed.
    expect(await settings('AGENT_STATUS')).toMatchObject({ success: true, result: { walletId: null, canPair: false } });
  });

  it('makes a page that asks during the start wait for the check, not see "no wallet"', async () => {
    await pairedAssistant();
    const worker = restartWorker();
    let answer: Record<string, unknown> | null = null;
    const asked = settings('AGENT_STATUS').then((reply) => { answer = reply; });
    await settled();
    expect(answer).toBeNull();
    worker.settle(true);
    await asked;
    expect(answer).toMatchObject({ success: true, result: { walletId: 7, canPair: true } });
  });

  it('keeps a lock an assistant asked for across a worker start', async () => {
    const assistant = await pairedAssistant();
    lock.mockImplementationOnce(locks);
    expect(await assistant.call('lock_wallet')).toEqual({ ok: true, result: { status: 'locked' } });

    // The worker starts again (Chrome was closed and opened). This wallet has no unlock method, so
    // the start clears a lock it finds as a stray one, unless an assistant asked for it.
    const worker = restartWorker();
    assistant.reconnect();
    if (isStrayLock({ hasUnlockMethod: false, keptForAssistant: await assistantLockHolds(7) })) WalletStore.setLocked(false);
    worker.settle(true);
    await settled();
    expect(await assistant.call('get_balance')).toEqual({ ok: false, code: 'LOCKED' });
    expect(await assistant.call('wallet_status')).toMatchObject({ ok: true, result: { wallet: { locked: true } } });
  });

  it.each([
    ['unlocks the wallet', () => WalletStore.setLocked(false)],
    ['logs out', () => Object.assign(walletStore, { loggedWallet: null, isLocked: false })],
  ])('keeps no lock once the person %s', async (_name, act) => {
    const assistant = await pairedAssistant();
    lock.mockImplementationOnce(locks);
    await assistant.call('lock_wallet');
    expect(await assistantLockHolds(7)).toBe(true);
    act();
    await settled();
    // A lock found at a later start is then a stray one again.
    expect(await assistantLockHolds(7)).toBe(false);
  });

  it('notes the lock before the wallet is locked, and not at all when locking fails', async () => {
    const assistant = await pairedAssistant();
    let notedFirst: boolean | null = null;
    lock.mockImplementationOnce(async () => {
      notedFirst = await assistantLockHolds(7);
      throw new Error('lock failed');
    });
    expect(await assistant.call('lock_wallet')).toEqual({ ok: false, code: 'INTERNAL' });
    expect(notedFirst).toBe(true);
    await settled();
    expect(await assistantLockHolds(7)).toBe(false);
  });

  it('asks the worker to lock the wallet the request was checked for, and keeps no note of a lock it held back', async () => {
    const assistant = await pairedAssistant();
    // The worker's lock found another wallet open in the step that would have set it.
    lock.mockImplementationOnce(async () => {
      walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 8, network: Network.MAINNET } as typeof walletStore.loggedWallet;
      return false;
    });
    expect(await assistant.call('lock_wallet')).toEqual({ ok: false, code: 'WALLET_NOT_ALLOWED' });
    expect(lock).toHaveBeenCalledWith(7);
    expect(walletStore.isLocked).toBe(false);
    await settled();
    expect(await assistantLockHolds(7)).toBe(false);
    expect(await assistantLockHolds(8)).toBe(false);
  });

  it('is asked by the worker start before it clears a lock as a stray one', () => {
    const source = readFileSync(join(__dirname, '..', 'background.ts'), 'utf8');
    const rule = source.indexOf('isStrayLock({');
    expect(rule).toBeGreaterThan(-1);
    expect(source).toContain('keptForAssistant: await assistantLockHolds(walletStore.loggedWallet.id)');
    // Before the auto-lock check and the login, and the only place the start clears a lock.
    expect(rule).toBeLessThan(source.indexOf('const autoLockChecked = await runAutoLockCheck();'));
    expect(source.slice(0, source.indexOf('const autoLockChecked = await runAutoLockCheck();')).match(/WalletStore\.setLocked\(false\)/g)).toHaveLength(1);
  });

  it('is told by the worker only after the stored wallet, the auto-lock and the login', () => {
    // The promise handed to startAgentBridge is settled in background.ts. Reading the source keeps
    // the order from drifting: true only after the auto-lock check and the login, false otherwise.
    const source = readFileSync(join(__dirname, '..', 'background.ts'), 'utf8');
    const at = (needle: string) => {
      const index = source.indexOf(needle);
      expect(index, needle).toBeGreaterThan(-1);
      return index;
    };
    const stored = at('!(await isStoredWallet(walletStore.loggedWallet.id))');
    const network = at('await recordIsOnRemovedNetwork(walletStore.loggedWallet)');
    const autoLock = at('const autoLockChecked = await runAutoLockCheck();');
    const login = at('await walletManager.login(walletStore.loggedWallet);');
    const open = at('settleSessionChecked(autoLockChecked);');
    expect([stored, network, autoLock, login, open]).toEqual([stored, network, autoLock, login, open].sort((a, b) => a - b));
    expect(at('settleSessionChecked(false);')).toBeGreaterThan(open);
    // Started with the worker's own lock and the session check (and what proposals need of the worker).
    expect(source).toMatch(/startAgentBridge\(\{\s*lock: lockWalletForAssistant,\s*sessionChecked,/);
    // The connector reads the owner's "Require a trusted device" rule from the wallet manager,
    // never from a page, and as three answers: the settings in memory are the disabled defaults
    // until they were read, and after a failed read.
    expect(source).toContain('setTrustedDevicePolicy(() => walletManager.trustedDeviceRuleForSend());');
    expect(source).not.toContain('requiresRemoteForSend(walletManager.getRemoteSigningSettings())');
    // An assistant's lock names its wallet all the way down to the step that sets it.
    expect(source).toContain('await walletManager.lockIfLogged(walletId)');
    // Every settle is one of the three reviewed ones.
    expect(source.match(/settleSessionChecked\(/g)).toHaveLength(3);
  });
});
