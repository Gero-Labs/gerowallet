/**
 * Wires the agent connector to the worker: the private store, the flag mirror, the wallet store
 * and the WebSocket links to the local Gero bridges. Background only.
 *
 * Never log a frame, a pairing code or a read result.
 */
import { SENDER, TARGET } from '@/chrome/config';
import { focusOrCreatePopup } from '@/chrome/serialization';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';
import { debugLog } from '@/utils/debug';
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
import { AGENT_ACCESS_FLAG, AGENT_LINK_ALARM, AGENT_LINK_ALARM_MINUTES } from './config';
import { createAgentLinks, type LinkSocket } from './link';
import { type AgentKv, createPairingStore } from './pairings';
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

function bigintOf(value: unknown): bigint {
  try {
    return BigInt(typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? value : 0);
  } catch {
    return 0n;
  }
}

/**
 * Lovelace in the wallet's spendable, proven UTxOs: what a send could use now. Counted from the
 * UTxO set itself, which is what coin selection uses, and not read from
 * `account.controlled_amount`: the store derives that from the provider's stake-level total
 * (`spendableControlledAmount()` takes the rewards and the locked shares off), so it follows the
 * last account read and not the UTxO set.
 */
function spendableLovelace(): bigint {
  let sum = 0n;
  for (const utxo of (walletStore.utxos ?? []) as unknown[]) {
    sum += bigintOf((utxo as [unknown, { value?: { coins?: unknown } } | undefined] | null)?.[1]?.value?.coins);
  }
  return sum;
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
      spendable: spendableLovelace(),
      syncing: walletStore.isSyncing === true,
      account: walletStore.account,
      tokens: (walletStore.tokens ?? {}) as Record<string, AgentToken>,
      programmableTokens: (walletStore.programmableTokens ?? {}) as Record<string, AgentToken>,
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
  // As tall as the approval popups: the wallet list has to fit under the notice.
  const tab = await focusOrCreatePopup(url, 470, 852);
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

/**
 * Keeps the re-dial alarm only while a pairing wants a connection. It wakes a stopped worker twice
 * a minute, so it must not exist for people who never turned the connector on.
 */
function keepAlarm(pairingCount: number): void {
  try {
    if (pairingCount === 0) {
      void chrome.alarms.clear(AGENT_LINK_ALARM);
      return;
    }
    // Created only when missing: creating it again would push its next run back each time.
    void chrome.alarms.get(AGENT_LINK_ALARM).then((existing) => {
      if (!existing) void chrome.alarms.create(AGENT_LINK_ALARM, { periodInMinutes: AGENT_LINK_ALARM_MINUTES });
    });
  } catch {
    // No alarms (tests): the worker start and the settings requests still refresh.
  }
}

// OX Agent: [javascript-authorization-security] the worker dials only 127.0.0.1 at a port a pairing
// stored, and serves nothing on a connection until the bridge proved the pairing key.
const links = createAgentLinks({
  bridge,
  pairings,
  enabled,
  onWanted: keepAlarm,
  log: message => debugLog('🤖', message),
  openSocket: (url) => new WebSocket(url) as unknown as LinkSocket,
  random,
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
  unlockedWalletId: () => {
    const wallet = loggedWallet();
    return wallet && !wallet.isLocked ? wallet.id : null;
  },
  linkStates: links.states,
  refresh: links.refresh,
  restart: links.restart,
});

/**
 * Dials the paired bridges on worker start when everything allows it, and again on the alarm: a
 * stopped worker wakes for it and finds a bridge started since. The first refresh creates the
 * alarm when a pairing wants a connection and removes it otherwise (`keepAlarm`).
 */
export function startAgentBridge(deps: { lock: () => Promise<void> }): void {
  lockWallet = deps.lock;
  void links.refresh().catch(() => undefined);
  try {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === AGENT_LINK_ALARM) void links.refresh().catch(() => undefined);
    });
  } catch {
    // No alarms (tests): the worker start and the settings requests still refresh.
  }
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
