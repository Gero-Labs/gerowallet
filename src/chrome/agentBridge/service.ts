/**
 * Wires the agent connector to the worker: the private store, the flag mirror, the wallet store
 * and Chrome's native messaging. Background only.
 *
 * Never log a frame, a pairing code or a read result.
 */
import { SENDER, TARGET } from '@/chrome/config';
import { focusOrCreatePopup } from '@/chrome/serialization';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';
import {
  dappStakedLockedLovelace,
  totalListedLockedLovelace,
  totalUnconfirmedLovelace,
  walletStore,
} from '@/stores/walletStore';
import { getPrivate, getPrivateEntries, removePrivate, setPrivate } from '@/utils/privateStore';
import type { AgentBridgeMessage } from '../agentBridgeMessages';
import { createActivityLog } from './activity';
import { type AgentLoggedWallet, createAgentBridge } from './bridge';
import { AGENT_ACCESS_FLAG } from './config';
import { type AgentKv, createPairingStore } from './pairings';
import { createAgentPort, type NativePort } from './port';
import type { AgentKey, AgentToken } from './reads';
import { AgentSettingsError, createAgentSettings } from './settings';

const SWITCH_KEY = 'agentAccess:enabled';

const kv: AgentKv = {
  get: getPrivate,
  set: setPrivate,
  remove: removePrivate,
  entries: getPrivateEntries,
};

const now = () => Date.now();
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

async function flagOn(): Promise<boolean> {
  return (await readFeatureFlagMirror())[AGENT_ACCESS_FLAG] === true;
}

async function switchOn(): Promise<boolean> {
  return (await getPrivate<unknown>(SWITCH_KEY)) === true;
}

async function permissionGranted(): Promise<boolean> {
  try {
    return typeof chrome !== 'undefined' && !!chrome.permissions?.contains
      && await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}

function bigintOf(value: unknown): bigint {
  try {
    return BigInt(typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? value : 0);
  } catch {
    return 0n;
  }
}

function loggedWallet(): AgentLoggedWallet | null {
  const record = walletStore.loggedWallet as Partial<Record<'id' | 'name' | 'chain' | 'network', unknown>> | null;
  if (!record || typeof record.id !== 'number') return null;
  let accountIndex = 0;
  try {
    accountIndex = resolveAccountIndex(record as Parameters<typeof resolveAccountIndex>[0]);
  } catch {
    return null;
  }
  return {
    id: record.id,
    name: typeof record.name === 'string' ? record.name : '',
    chain: typeof record.chain === 'string' ? record.chain : '',
    network: typeof record.network === 'string' ? record.network : '',
    accountIndex,
    isLocked: walletStore.isLocked !== false,
    snapshot: () => ({
      account: walletStore.account,
      tokens: (walletStore.tokens ?? {}) as Record<string, AgentToken>,
      transactions: Array.isArray(walletStore.transactions) ? walletStore.transactions : [],
      paymentKeys: (walletStore.keys?.payment ?? []) as AgentKey[],
      locked: {
        programmable: bigintOf(walletStore.programmableLockedLovelace),
        programmableOutsideStake: bigintOf(walletStore.programmableLockedLovelaceOutsideStake),
        listed: totalListedLockedLovelace(),
        dappStaked: dappStakedLockedLovelace(),
        unconfirmed: totalUnconfirmedLovelace(),
      },
    }),
  };
}

const pairings = createPairingStore(kv, { now, random });
const activity = createActivityLog(kv, now);
const enabled = async () => (await flagOn()) && (await switchOn());

// Set by startAgentBridge: the worker's own lock (background.ts `lockWallet`), so a lock asked for
// by an assistant also answers waiting dApp approvals, like every other lock.
let lockWallet: () => Promise<void> = () => Promise.reject(new Error('agent bridge not started'));

/** Gero's login window (the side panel page in a popup), told which pairing asked. */
async function openUnlock(pairingId: string): Promise<{ closed: Promise<void> }> {
  const url = chrome.runtime.getURL(`sidepanel/index.html?agentUnlock=${encodeURIComponent(pairingId)}`);
  const tab = await focusOrCreatePopup(url, 470, 600);
  const windowId = tab.windowId;
  const closed = new Promise<void>((resolve) => {
    const onRemoved = (id: number) => {
      if (id !== windowId) return;
      chrome.windows.onRemoved.removeListener(onRemoved);
      resolve();
    };
    chrome.windows.onRemoved.addListener(onRemoved);
  });
  return { closed };
}

const bridge = createAgentBridge({
  pairings, activity, now, random, enabled, wallet: loggedWallet,
  lock: () => lockWallet(),
  openUnlock,
});

const port = createAgentPort({
  bridge,
  shouldConnect: async () => (await enabled()) && (await permissionGranted()) && (await pairings.list()).length > 0,
  connect: (host) => chrome.runtime.connectNative(host) as unknown as NativePort,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

const settings = createAgentSettings({
  pairings,
  activity,
  bridge,
  flagOn,
  switchOn,
  setSwitch: (on) => setPrivate(SWITCH_KEY, on),
  permissionGranted,
  unlockedWalletId: () => {
    const wallet = loggedWallet();
    return wallet && !wallet.isLocked ? wallet.id : null;
  },
  connected: port.connected,
  refresh: port.refresh,
  restart: port.restart,
});

/** Opens the connection on worker start when everything allows it. */
export function startAgentBridge(deps: { lock: () => Promise<void> }): void {
  lockWallet = deps.lock;
  void port.refresh().catch(() => undefined);
}

interface Request {
  readonly id?: unknown;
  readonly data?: unknown;
}

type SendResponse = (response: { id: unknown; data: Record<string, unknown>; target: string; sender: string }) => void;

/** One handler per settings message, registered with `app.addToOptions` (extension pages only). */
export function agentBridgeHandler(method: AgentBridgeMessage) {
  return async (request: Request, sendResponse: SendResponse): Promise<true> => {
    const reply = (data: Record<string, unknown>) => sendResponse({ id: request.id, data, target: TARGET, sender: SENDER.extension });
    try {
      const data = (request.data && typeof request.data === 'object' ? request.data : {}) as Record<string, unknown>;
      reply({ success: true, result: await settings[method](data) });
    } catch (error) {
      reply({ success: false, error: error instanceof AgentSettingsError ? error.code : 'SERVER' });
    }
    return true;
  };
}
