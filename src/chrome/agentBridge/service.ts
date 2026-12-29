/**
 * Wires the agent connector to the worker: the private store, the flag mirror, the wallet store
 * and the WebSocket links to the local Gero bridges. Background only.
 *
 * Never log a frame, a pairing code or a read result.
 */
import { watch } from 'vue';
import { SENDER, TARGET } from '@/chrome/config';
import type { PanelPlace } from '@/chrome/panelPlaces';
import { focusOrCreatePopup } from '@/chrome/serialization';
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';
import { baseUnitsToDecimalString } from '@/shared/utils/amount';
import { debugLog } from '@/utils/debug';
import networks from '@/utils/networks';
import {
  dappStakedLockedLovelace,
  totalListedLockedLovelace,
  walletStore,
} from '@/stores/walletStore';
import { getPrivate, getPrivateEntries, removePrivate, setPrivate, withPrivateTransaction } from '@/utils/privateStore';
import type { AgentBridgeMessage } from '../agentBridgeMessages';
import { createActivityLog } from './activity';
import { createAssistantLock } from './assistantLock';
import { type AgentLoggedWallet, createAgentBridge, unservedReason } from './bridge';
import {
  AGENT_ACCESS_FLAG, AGENT_LINK_ALARM, AGENT_LINK_ALARM_MINUTES, AGENT_PROPOSALS_FLAG, AGENT_ROUTE_FLAG, AGENT_ROUTE_IDLE_SECONDS, AGENT_STARTUP_WAIT_MS,
} from './config';
import { createAgentLinks, type LinkSocket } from './link';
import { type AgentKv, createPairingStore } from './pairings';
import type { AgentKey, AgentToken } from './reads';
import { historyCheckpoint } from '@/services/historyCheckpoint';
import { createPhoneOrigin, createProposals, type ProposalDeps } from './proposals';
import { createProposalAlerts, openPaymentsTab, proposalAlertText, proposalOfNotification, showInMini } from './proposalAlert';
import { proposalStoreDeps, proposalWalletFacts } from './proposalWiring';
import type { Presence } from './route';
import { AgentSettingsError, createAgentSettings } from './settings';
import { createResearch } from './research';
import { walletBindingOf } from './walletBinding';

const SWITCH_KEY = 'agentAccess:enabled';

const kv: AgentKv = {
  transaction: withPrivateTransaction,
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
 * The worker's startup has checked the session it restored from storage: the wallet is one the
 * database still holds, on a network this build has, and an overdue auto-lock has been applied
 * (background.ts). Until then the store can read "open and unlocked" for a session that is about
 * to be locked or logged out, so the connector knows no wallet and dials no bridge. A start whose
 * check failed never opens: the next worker start tries again.
 */
let sessionOpen = false;
let sessionSettled = false;
let sessionChecked: Promise<boolean> = Promise.resolve(false);

/** Settles once the session check has, or after `AGENT_STARTUP_WAIT_MS`, whichever is first. */
function sessionCheckSettled(): Promise<void> {
  if (sessionSettled) return Promise.resolve();
  const checked = sessionChecked;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, AGENT_STARTUP_WAIT_MS);
    void checked.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Lovelace in the wallet's spendable UTxOs (`walletStore.utxos`): what a send could use now. That
 * set holds the proven outputs and the ones still being confirmed (`WalletBg.publishSpendable`);
 * an output its own transaction contradicts is left out of it. Counted from the set itself, which
 * is what coin selection uses, and not read from `account.controlled_amount`: the store derives
 * that from the provider's stake-level total (`spendableControlledAmount()` takes the rewards and
 * the locked shares off), so it follows the last account read and not the UTxO set.
 */
function spendableLovelace(): bigint {
  let sum = 0n;
  for (const utxo of (walletStore.utxos ?? []) as unknown[]) {
    sum += bigintOf((utxo as [unknown, { value?: { coins?: unknown } } | undefined] | null)?.[1]?.value?.coins);
  }
  return sum;
}

/** The part of the spendable set still being confirmed (`unconfirmedFunds.confirming`). */
function confirmingLovelace(): bigint {
  const funds = walletStore.unconfirmedFunds as { confirming?: { lovelace?: unknown } } | null | undefined;
  return bigintOf(funds?.confirming?.lovelace);
}

function loggedWallet(): AgentLoggedWallet | null {
  if (!sessionOpen) return null;
  const record = walletStore.loggedWallet as Partial<Record<'id' | 'name' | 'chain' | 'network' | 'publicKey', unknown>> | null;
  if (!record || typeof record.id !== 'number') return null;
  // A pairing names a wallet by its identity, not by its id alone. A record with no account key
  // has none, and the connector then knows no wallet.
  const key = walletBindingOf({
    chain: typeof record.chain === 'string' ? record.chain : '',
    network: typeof record.network === 'string' ? record.network : '',
    publicKey: typeof record.publicKey === 'string' ? record.publicKey : undefined,
  });
  if (!key) return null;
  let accountIndex = 0;
  try {
    accountIndex = resolveAccountIndex(record as Parameters<typeof resolveAccountIndex>[0]);
  } catch {
    return null;
  }
  return {
    id: record.id,
    key,
    name: typeof record.name === 'string' ? record.name : '',
    chain: typeof record.chain === 'string' ? record.chain : '',
    network: typeof record.network === 'string' ? record.network : '',
    accountIndex,
    isLocked: walletStore.isLocked !== false,
    snapshot: () => ({
      spendable: spendableLovelace(),
      confirming: confirmingLovelace(),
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
      },
    }),
  };
}

const pairings = createPairingStore(kv, { now, random });
const activity = createActivityLog(kv, now);
const enabled = async () => (await flagOn()) && (await switchOn());

// Set by startAgentBridge: the worker's own lock for one named wallet (background.ts
// `lockWalletForAssistant`), so a lock asked for by an assistant also answers waiting dApp
// approvals, like every other lock. False: that wallet was no longer the logged one.
let lockWallet: (walletId: number) => Promise<boolean> = () => Promise.reject(new Error('agent bridge not started'));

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

const assistantLock = createAssistantLock(kv);

/** Whether a lock on this logged wallet is one an assistant asked for (the worker start asks). */
export const assistantLockHolds = (walletId: number): Promise<boolean> => assistantLock.holds(walletId);

/**
 * `lock_wallet` for the wallet the bridge checked the request against: noted first, so no worker
 * start finds the lock without the note and clears it as a stray one. A lock that did not happen
 * leaves no note.
 *
 * Writing the note takes a moment, and the person may switch wallets in it (to one this pairing
 * may not touch, on a network the connector does not serve). So the lock is for `walletId` only:
 * not asked for at all when another wallet is open once the note is written, and checked again
 * by the worker's lock in the step that sets it. False: nothing was locked.
 */
async function lockForAssistant(walletId: number): Promise<boolean> {
  await assistantLock.keep(walletId);
  let locked = false;
  try {
    locked = walletStore.loggedWallet?.id === walletId && await lockWallet(walletId);
    return locked;
  } finally {
    // A lock that failed after it was set keeps its note.
    const lockedAnyway = walletStore.loggedWallet?.id === walletId && walletStore.isLocked === true;
    if (!locked && !lockedAnyway) await assistantLock.forget().catch(() => undefined);
  }
}

// The person unlocked the wallet, logged out or switched wallets: that lock is over, and a lock a
// later start finds is not the assistant's.
watch(() => walletStore.isLocked, (locked) => {
  if (locked === false) void assistantLock.forget().catch(() => undefined);
}, { flush: 'sync' });

const research = createResearch(async id => {
  if (!(await enabled())) throw new AgentSettingsError('NOT_AVAILABLE');
  const wallet = loggedWallet();
  if (!wallet || wallet.isLocked || id !== wallet.id || unservedReason(wallet)) throw new AgentSettingsError('WRONG_WALLET');
});
watch([
  () => walletStore.loggedWallet?.id, () => walletStore.loggedWallet?.accountIndex,
  () => walletStore.loggedWallet?.network, () => walletStore.isLocked,
], () => research.clear(), { flush: 'sync' });

/**
 * What proposals need that lives in background.ts: the wallet's own signer, its submitter and the
 * request to the paired phone. Set by `startAgentBridge`. Only the owner's approval from a Gero
 * page reaches the first two (`proposals.owner`); an assistant's request never does.
 */
export interface ProposalExternals {
  sign: ProposalDeps['sign'];
  submit: ProposalDeps['submit'];
  phone: Pick<ProposalDeps['phone'], 'available' | 'rule' | 'request'> & {
    /**
     * Every paired signing phone of the open wallet said it verifies and shows a request that
     * says who asked (`walletManager.phoneShowsAgentRequests`). Only then is one sent.
     */
    showsAgentRequests: () => boolean;
    /** The labels of the paired signing phones that have not said so (`walletManager.phonesLackingAgentRequests`). */
    lackingAgentRequests?: () => string[];
  };
}
let proposalExternals: ProposalExternals | null = null;
const notStarted = (): Promise<never> => Promise.reject(new Error('agent bridge not started'));

/**
 * What the owner's alerts need of the worker around the connector (`background.ts`): its texts in
 * the wallet's language, and where the open Gero Mini side panels are.
 */
export interface AlertExternals {
  say: (key: string, params?: Record<string, unknown>) => Promise<string>;
  panels: () => PanelPlace[];
}
let alertExternals: AlertExternals | null = null;

/** The browser's windows and tabs, as the alerts use them. */
const surfaces = () => ({
  panels: () => alertExternals?.panels() ?? [],
  url: (path: string) => chrome.runtime.getURL(path),
  window: focusOrCreatePopup,
  tabs: chrome.tabs,
  windows: chrome.windows,
});

/** Gero Mini, where a request that asks on this computer is reviewed and approved. */
function openProposal(proposalId: string): void {
  try {
    void showInMini(proposalId, surfaces());
  } catch {
    // No window could be opened: the proposal still waits in Gero.
  }
}

/** A payment request's coin is shown in whole coins, as the Payments tab shows it (a millionth). */
const PROPOSAL_COIN_DECIMALS = 6;

/**
 * The wallet's own notification for a request that waits, whatever device it asks on: who asked
 * (the name the owner gave the app) and how much. The address is not in it: a notification
 * shortens it, and the owner checks it in full where they approve.
 */
const proposalAlerts = createProposalAlerts({
  text: async (alert) => {
    const say = alertExternals?.say;
    const wallet = sessionOpen ? loggedWallet() : null;
    if (!say || !wallet) return null;
    const name = (await pairings.get(alert.pairingId))?.name;
    const app = name || await say('settings.agentAccess.pairingName', { id: alert.pairingId });
    const ticker = networks.resolveCurrencyTicker(wallet.chain, wallet.network) || '';
    const amount = `${baseUnitsToDecimalString(alert.amount, PROPOSAL_COIN_DECIMALS)} ${ticker}`.trim();
    return proposalAlertText(say, { app, amount, balancesHidden: !!walletStore.config?.hideBalances });
  },
  show: (id, text) => chrome.notifications.create(id, {
    type: 'basic', iconUrl: chrome.runtime.getURL('public/logo128.png'), title: text.title, message: text.message,
  }),
  clear: (id) => {
    void chrome.notifications.clear(id).catch(() => undefined);
  },
  update: (id, text) => chrome.notifications.update(id, { title: text.title, message: text.message }),
});
// "Hide balances" turned on or off while a request's notification is up: it says its amount, or
// leaves it out, as the setting is now. (The worker's copy of the setting follows the wallet's
// stored one, wherever it was changed.)
watch(() => walletStore.config?.hideBalances === true, () => proposalAlerts.refresh());

/** The approval route's flag, from the mirror the pages write (`AGENT_ROUTE_FLAG`). Off unless exactly true. */
const routeFlagOn = async (): Promise<boolean> => (await readFeatureFlagMirror())[AGENT_ROUTE_FLAG] === true;
const phoneShowsRequests = (): boolean => proposalExternals?.phone.showsAgentRequests() === true;

/**
 * Whether the owner is at the computer, as the browser tells it (`chrome.idle`, the `idle`
 * permission): no input for `AGENT_ROUTE_IDLE_SECONDS` is `idle`, a locked screen `locked`. It only
 * reads; nothing here touches the wallet's own auto-lock clock. A browser that cannot say (no
 * such API) reads as `active`, which asks on the computer.
 */
function presence(): Promise<Presence> {
  return new Promise<Presence>((resolve) => {
    try {
      chrome.idle.queryState(AGENT_ROUTE_IDLE_SECONDS, state => resolve(state === 'idle' || state === 'locked' ? state : 'active'));
    } catch {
      resolve('active');
    }
  });
}

const proposals = createProposals({
  kv,
  now,
  newId: () => crypto.randomUUID(),
  flagOn: async () => (await readFeatureFlagMirror())[AGENT_PROPOSALS_FLAG] === true,
  // The owner's setting "Ask me on" decides where a request asks only while the approval route is on.
  routeOn: routeFlagOn,
  presence,
  // A prompt to look again, in worker memory: the alarm below and every read look too.
  later: (work, ms) => {
    setTimeout(work, ms);
  },
  wallet: () => {
    const wallet = loggedWallet();
    const facts = proposalWalletFacts();
    if (!wallet || wallet.isLocked || unservedReason(wallet) || !facts) return null;
    return { id: wallet.id, key: wallet.key, ...facts };
  },
  // Asked again before a request leaves for the phone and before signed bytes leave: the connector
  // on, the pairing still there and allowed to propose, and whether it holds the phone permission.
  pairingNow: async (id) => {
    if (!(await enabled())) return null;
    const scopes = (await pairings.get(id))?.scopes;
    return scopes?.propose === true ? { phone: scopes.phone === true } : null;
  },
  ...proposalStoreDeps(),
  sign: (txCbor, password) => proposalExternals ? proposalExternals.sign(txCbor, password) : notStarted(),
  submit: signed => proposalExternals ? proposalExternals.submit(signed) : notStarted(),
  phone: {
    available: () => proposalExternals?.phone.available() === true,
    shows: phoneShowsRequests,
    lacking: () => proposalExternals?.phone.lackingAgentRequests?.() ?? [],
    // No reader (the bridge has not been started) is no leave to sign here.
    rule: walletId => proposalExternals ? proposalExternals.phone.rule(walletId) : Promise.resolve('unknown'),
    // Who a request to the phone says asked: only with the approval route on and a phone that
    // shows it, and always the name the OWNER gave the pairing (empty when they gave none).
    origin: createPhoneOrigin({
      routeOn: routeFlagOn,
      phoneShows: phoneShowsRequests,
      pairingName: async (id) => {
        const pairing = await pairings.get(id);
        return pairing ? pairing.name ?? null : undefined;
      },
    }),
    request: (unsignedCbor, origin, onUnreachable, life) => proposalExternals ? proposalExternals.phone.request(unsignedCbor, origin, onUnreachable, life) : notStarted(),
  },
  notify: openProposal,
  alert: proposalAlerts.changed,
});

// The wallet was locked, logged out or switched: every request still waiting for the owner is
// over, and an approval that comes back for one (the phone's) is not used. An assistant can lock
// the wallet itself, so a lock must not leave a request alive behind it. The worker's own start,
// which fills the store from nothing, is not such a change.
watch([
  () => walletStore.loggedWallet?.id, () => walletStore.loggedWallet?.accountIndex,
  () => walletStore.loggedWallet?.network, () => walletStore.isLocked,
], ([id, account, network, locked], [oldId, oldAccount, oldNetwork]) => {
  if (oldId === undefined) return;
  if (locked === true || id !== oldId || account !== oldAccount || network !== oldNetwork) void proposals.cancelAll().catch(() => undefined);
}, { flush: 'sync' });

const bridge = createAgentBridge({
  research: research.read,
  // An assistant reaches these three and nothing else of the proposals.
  proposals: { propose: proposals.propose, status: proposals.status, cancelPairing: proposals.cancelPairing },
  pairings, activity, now, random, enabled, wallet: loggedWallet,
  lock: lockForAssistant,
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
  ready: () => sessionOpen,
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
  research: research.owner,
  proposals: proposals.owner,
  cancelProposals: proposals.cancelPairing,
  cancelAllProposals: proposals.cancelAll,
  forgetProposalSettings: proposals.forgetPairing,
  keepProposalSettings: proposals.keepPairings,
  proposalsFlagOn: async () => (await readFeatureFlagMirror())[AGENT_PROPOSALS_FLAG] === true,
  phoneAvailable: () => proposalExternals?.phone.available() === true,
  routeFlagOn,
  phoneShowsRequests,
  setSwitch: (on) => {
    if (!on) research.clear();
    return setPrivate(SWITCH_KEY, on);
  },
  unlockedWallet: () => {
    const wallet = loggedWallet();
    return wallet && !wallet.isLocked ? { id: wallet.id, key: wallet.key, unserved: unservedReason(wallet) } : null;
  },
  forgetWallet: async (walletId) => {
    await research.forget(walletId);
    await proposals.forgetWallet(walletId);
    // A hole in the deleted wallet's history is none in the next wallet with its id.
    await historyCheckpoint.forget(walletId).catch(() => undefined);
    // A lock an assistant asked for on this wallet is no lock on the one that takes its id.
    if (await assistantLock.holds(walletId)) await assistantLock.forget();
  },
  linkStates: links.states,
  refresh: async () => {
    if (!(await enabled())) {
      research.clear();
      // The connector went off (its flag, or the switch): nothing waits for the owner any more.
      await proposals.cancelAll();
    }
    await links.refresh();
  },
  restart: links.restart,
});

/**
 * Has the open wallet's waiting payment requests looked at again (`proposals.look`): one that
 * has waited long enough under the setting Auto goes to the owner's phone as well. The alarm
 * runs twice a minute while a pairing lives, so a worker that was stopped and woken does it too.
 * Nothing before the startup has checked the session, and `look` itself asks for the open,
 * unlocked wallet and the approval route's flag.
 */
function lookAtProposals(): void {
  const wallet = sessionOpen ? loggedWallet() : null;
  if (!wallet) return;
  void proposals.look({ id: wallet.id, key: wallet.key }).catch(() => undefined);
}

/**
 * Dials the paired bridges once the worker's startup has checked the restored session
 * (`sessionChecked` resolves true), and again on the alarm: a stopped worker wakes for it and
 * finds a bridge started since. That first refresh creates the alarm when a pairing wants a
 * connection and removes it otherwise (`keepAlarm`). The alarm listener is registered at once, as
 * a worker woken by the alarm needs it; a tick before the check is done dials nothing and leaves
 * the alarm as it is. A check that fails or never settles leaves the connector shut.
 */
export function startAgentBridge(deps: { lock: (walletId: number) => Promise<boolean>; sessionChecked: Promise<boolean>; proposals?: ProposalExternals; alerts?: AlertExternals }): void {
  lockWallet = deps.lock;
  proposalExternals = deps.proposals ?? null;
  alertExternals = deps.alerts ?? null;
  try {
    // A click on a request's notification: the Payments tab, where it waits.
    chrome.notifications?.onClicked.addListener((notificationId) => {
      const proposalId = proposalOfNotification(notificationId);
      if (!proposalId) return;
      void openPaymentsTab(proposalId, surfaces());
      void chrome.notifications.clear(notificationId).catch(() => undefined);
    });
  } catch {
    // No notifications (tests): the request still waits on the page.
  }
  sessionOpen = false;
  sessionSettled = false;
  const checked = deps.sessionChecked.then(ok => ok === true, () => false);
  sessionChecked = checked;
  void checked.then((ok) => {
    // A later start (tests) replaces the promise: only the current one opens the session.
    if (sessionChecked !== checked) return;
    sessionSettled = true;
    sessionOpen = ok;
    if (ok) {
      void links.refresh().catch(() => undefined);
      // A worker that was restarted finds the requests that waited meanwhile.
      lookAtProposals();
    }
  });
  try {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== AGENT_LINK_ALARM) return;
      void links.refresh().catch(() => undefined);
      lookAtProposals();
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
      // A page opened right after the worker started: wait for the session check instead of
      // answering "no wallet" for a moment. Past the wait the request runs with what is known.
      await sessionCheckSettled();
      reply({ success: true, result: await settings[method](data) });
    } catch (error) {
      reply({ success: false, error: error instanceof AgentSettingsError ? error.code : 'SERVER' });
    }
    return true;
  };
}
