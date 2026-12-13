import { describe, expect, it, vi } from 'vitest';
import { AGENT_BRIDGE_MESSAGES } from '../agentBridgeMessages';
import { CONTENT_SCRIPT_OPTIONS_METHODS, EXTENSION_PAGE_ONLY_METHODS } from '../senderTrust';
import { createActivityLog } from './activity';
import { createAgentBridge } from './bridge';
import { createPairingStore } from './pairings';
import { AgentSettingsError, createAgentSettings } from './settings';
import { countingRandom, memoryKv } from './testKit';

function setup(state: { flag?: boolean; on?: boolean; walletId?: number | null } = {}) {
  const kv = memoryKv();
  const now = () => 1;
  const random = countingRandom();
  const pairings = createPairingStore(kv, { now, random });
  const activity = createActivityLog(kv, now);
  const bridge = createAgentBridge({ pairings, activity, now, random, enabled: async () => true, wallet: () => null,
    lock: async () => undefined, openUnlock: async () => ({ closed: new Promise<void>(() => undefined) }) });
  let on = state.on ?? true;
  const refresh = vi.fn(async () => undefined);
  const restart = vi.fn(async () => undefined);
  const settings = createAgentSettings({
    pairings, activity, bridge,
    flagOn: async () => state.flag ?? true,
    switchOn: async () => on,
    setSwitch: async (value) => { on = value; },
    permissionGranted: async () => true,
    unlockedWalletId: () => (state.walletId === undefined ? 7 : state.walletId),
    connected: () => false,
    refresh, restart,
  });
  return { settings, kv, refresh, restart };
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
    expect(await code(setup({ flag: false }).settings.AGENT_SET_ENABLED({ enabled: true }))).toBe('NOT_AVAILABLE');
  });

  it('shows the code once and never a key', async () => {
    const { settings, refresh } = setup();
    const started = await settings.AGENT_PAIR_START({}) as { code: string; pairing: { id: string } };
    expect(started.code).toMatch(/^[0-9a-f]{8}\.[a-z2-7]{26}$/);
    expect(refresh).toHaveBeenCalled();
    const status = JSON.stringify(await settings.AGENT_STATUS({}));
    expect(status).not.toContain(started.code.split('.')[1]);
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
});
