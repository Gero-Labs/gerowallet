/**
 * The settings requests a Gero page sends about the connector (`AGENT_BRIDGE_MESSAGES`, extension
 * pages only). Pure over its dependencies so the rules are testable: the pairing code leaves the
 * worker once, in the answer to AGENT_PAIR_START, and no answer carries a pairing key.
 */
import type { AgentBridgeMessage } from '../agentBridgeMessages';
import type { ActivityLog } from './activity';
import type { AgentBridge } from './bridge';
import networks from '@/utils/networks';
import { MIN_BRIDGE_VERSION, RECOMMENDED_BRIDGE_VERSION } from './config';
import type { LinkState } from './link';
import { namesWallet, pairingName, type AgentScopes, type MayWiden, type PairingStore } from './pairings';
import { isPairingId } from './protocol';

export interface AgentSettingsDeps {
  pairings: PairingStore;
  activity: ActivityLog;
  bridge: AgentBridge;
  flagOn: () => Promise<boolean>;
  switchOn: () => Promise<boolean>;
  setSwitch: (on: boolean) => Promise<void>;
  /**
   * The logged wallet when it is unlocked, else null. `unserved` says why the connector does not
   * answer for its chain or network (`unservedReason`), or is null when it does.
   */
  unlockedWallet: () => { id: number; key: string; unserved: string | null } | null;
  /** Connection state per pairing id. */
  linkStates: () => Record<string, LinkState>;
  /** Opens or closes bridge connections to match the gates. */
  refresh: () => Promise<void>;
  /** Closes one pairing's connection (or every one) and dials again. */
  restart: (pairingId?: string) => Promise<void>;
  research?: (data: Record<string, unknown>) => Promise<unknown>;
  /** The owner's actions on proposals (`proposals.ts` `owner`). */
  proposals?: (data: Record<string, unknown>) => Promise<unknown>;
  /** Ends what a pairing asked for and nobody answered yet: it was removed, or lost a payment permission. */
  cancelProposals?: (pairingId: string) => Promise<void>;
  /** Ends every request still waiting: the connector was switched off. */
  cancelAllProposals?: () => Promise<void>;
  /** Drops the payment settings a removed pairing had of its own (`proposals.ts` `forgetPairing`). */
  forgetProposalSettings?: (pairingId: string) => Promise<void>;
  /** Drops the payment settings kept for any pairing that is not among the live ones (`keepPairings`). */
  keepProposalSettings?: (live: readonly string[]) => Promise<void>;
  /** The proposals flag. The payment permissions are given only while it is on. */
  proposalsFlagOn?: () => Promise<boolean>;
  /** Whether a phone can be asked for the open wallet: remote signing on and a signing device paired. */
  phoneAvailable?: () => boolean;
  /** The approval route's flag (`AGENT_ROUTE_FLAG`). Off, a pairing is not named. */
  routeFlagOn?: () => Promise<boolean>;
  /** Whether every paired signing phone of the open wallet said it shows a request that says who asked. */
  phoneShowsRequests?: () => boolean;
  /** Drops what else the connector keeps under a wallet id (payment records, the lock note). */
  forgetWallet?: (walletId: number) => Promise<void>;
}

export class AgentSettingsError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Data = { id?: unknown; enabled?: unknown; scopes?: unknown; shared?: unknown; walletId?: unknown; name?: unknown; pairingId?: unknown };

function pairingIdOf(data: Data): string {
  if (!isPairingId(data.id)) throw new AgentSettingsError('BAD_REQUEST');
  return data.id;
}

export function createAgentSettings(deps: AgentSettingsDeps): Record<AgentBridgeMessage, (data: Data) => Promise<unknown>> {
  /** What follows a pairing's removal: its connection ends, then its log goes. */
  async function ended(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      deps.bridge.forget(id);
      await deps.cancelProposals?.(id);
      await deps.forgetProposalSettings?.(id);
      // The removed pairing's connection ends now; its log goes once no frame can add to it.
      await deps.restart(id);
      await deps.activity.clear(id);
    }
  }

  /**
   * The rules of giving more, for one pairing (`mayWiden`) and for the wallet's permissions for
   * all apps. Both are asked by the pairing store in the queued step that writes, about what is
   * held then, and only the private store is awaited in them (the flag mirror is in it). Giving
   * is held back like a pairing while the connector's flag or the owner's switch is off. The
   * payment permissions have rules of their own, and the page hiding a tick is not one of them:
   * given only while proposals are on, and the phone request only beside the permission to
   * propose and where a phone can be asked.
   */
  async function givingAllowed(held: AgentScopes, next: AgentScopes): Promise<void> {
    if (!(await deps.flagOn())) throw new AgentSettingsError('NOT_AVAILABLE');
    if (!(await deps.switchOn())) throw new AgentSettingsError('NOT_ENABLED');
    const gives = (scope: 'propose' | 'phone') => next[scope] && !held[scope];
    if ((gives('propose') || gives('phone')) && !(await deps.proposalsFlagOn?.())) throw new AgentSettingsError('NOT_AVAILABLE');
    if (gives('phone')) {
      if (!next.propose) throw new AgentSettingsError('BAD_REQUEST');
      if (deps.phoneAvailable?.() !== true) throw new AgentSettingsError('PHONE_UNAVAILABLE');
    }
  }
  const mayWiden: MayWiden = async (pairing, next) => {
    await givingAllowed(pairing.scopes, next);
    // Read last, with nothing awaited between it and the write: the pairing's own wallet, open
    // and unlocked. Otherwise the row of another wallet, still listed after a switch, could be
    // widened by whoever sits at the wallet that is open now.
    const wallet = deps.unlockedWallet();
    if (!wallet || !namesWallet(pairing, wallet)) throw new AgentSettingsError('WRONG_WALLET');
  };

  return {
    async AGENT_STATUS() {
      const wallet = deps.unlockedWallet();
      // A pairing made for this id under another identity is for a wallet that is gone (a deleted
      // wallet's id comes back): it is forgotten, never shown as this wallet's.
      if (wallet) await ended(await deps.pairings.removeForWallet(wallet.id, wallet.key));
      const [flag, enabled, pairings, route] = await Promise.all([deps.flagOn(), deps.switchOn(), deps.pairings.list(), deps.routeFlagOn?.() ?? false]);
      const states = deps.linkStates();
      const phoneApproval = !!wallet && deps.phoneAvailable?.() === true;
      return {
        flag,
        enabled,
        // The open, unlocked wallet: only its pairings can be given more to read.
        walletId: wallet?.id ?? null,
        // Its permissions for all apps: what a new app starts with, and what an app holds whose
        // `shared` says it follows them.
        sharedScopes: wallet ? await deps.pairings.sharedScopes(wallet.id) : null,
        // Whether a pairing can be made for it (its chain and network are served).
        canPair: !!wallet && wallet.unserved === null,
        connected: Object.values(states).includes('connected'),
        // A name is shown and used only while the approval route is on: off, every page reads as before it.
        pairings: pairings.map(pairing => ({ ...pairing, name: route ? pairing.name : null, link: states[pairing.id] ?? 'waiting' })),
        // The networks the registry says are served, for the page's sentence about them.
        networks: networks.agentAccessNetworks(),
        bridge: { min: MIN_BRIDGE_VERSION, recommended: RECOMMENDED_BRIDGE_VERSION },
        // Whether the phone request can be offered for the open wallet (the worker checks again).
        phoneApproval,
        // The approval route is on: a paired app can be named.
        naming: route === true,
        // And the open wallet's phone says it shows a request in full (who asked, the whole address),
        // so a request for any address may go straight to it. The worker decides again per request.
        phoneShowsRequests: route === true && phoneApproval && deps.phoneShowsRequests?.() === true,
      };
    },

    async AGENT_SET_ENABLED(data) {
      if (typeof data.enabled !== 'boolean') throw new AgentSettingsError('BAD_REQUEST');
      if (data.enabled && !(await deps.flagOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      await deps.setSwitch(data.enabled);
      // Switched off: what was waiting for the owner is over, and no later answer is used.
      if (!data.enabled) await deps.cancelAllProposals?.();
      await deps.refresh();
      return { enabled: data.enabled };
    },

    async AGENT_PAIR_START() {
      if (!(await deps.flagOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      if (!(await deps.switchOn())) throw new AgentSettingsError('NOT_ENABLED');
      // A pairing is made only for a wallet the connector answers for: the build's network list
      // is not only a check on reads.
      const wallet = deps.unlockedWallet();
      if (!wallet) throw new AgentSettingsError('NO_WALLET');
      if (wallet.unserved) throw new AgentSettingsError(wallet.unserved);
      // Nothing kept for an earlier pairing may meet the new one, should it get that one's id.
      await deps.keepProposalSettings?.((await deps.pairings.list()).map(pairing => pairing.id));
      // It starts with the wallet's permissions for all apps, less what cannot be given now.
      const proposalsOn = (await deps.proposalsFlagOn?.()) === true;
      const created = await deps.pairings.create({ id: wallet.id, key: wallet.key }, scope => scope !== 'propose' || proposalsOn);
      if (!created.ok) throw new AgentSettingsError(created.code);
      await deps.refresh();
      return { pairing: created.view, code: created.code };
    },

    // Works whatever the flag and the switch say: access can always be taken away.
    async AGENT_REMOVE_PAIRING(data) {
      const id = pairingIdOf(data);
      await deps.pairings.remove(id);
      await ended([id]);
      return { removed: id };
    },

    /**
     * A wallet is being deleted (sent by the deletion flow before the record goes). Everything the
     * connector keeps for it goes too, whatever the flag and the switch say: its id comes back for
     * the next PassKey wallet, which must find nothing of this one.
     */
    async AGENT_WALLET_REMOVED(data) {
      const walletId = data.walletId;
      if (typeof walletId !== 'number' || !Number.isSafeInteger(walletId)) throw new AgentSettingsError('BAD_REQUEST');
      const removed = await deps.pairings.removeForWallet(walletId);
      await ended(removed);
      await deps.forgetWallet?.(walletId);
      return { removed };
    },

    /**
     * Taking a permission away works for any pairing, whatever is open and whatever the flag and
     * the switch say. Giving one is held back like a pairing while either is off, and needs the
     * pairing's own wallet open and unlocked: otherwise the row of another wallet, still listed
     * after a switch, could be widened by whoever sits at the wallet that is open now.
     *
     * Whether a change gives anything is judged by the pairing store, in the same queued step
     * that writes it, and these checks run there: two requests sent at the same moment (one
     * taking a permission away, one naming it as on) are then judged one after the other, so the
     * second cannot give back what the first took without passing them.
     *
     * With `shared: true` the pairing is put (back) on the wallet's permissions for all apps and
     * follows them; when those hold more than it does, that is giving, under the same rules. Any
     * other change makes its permissions its own.
     */
    async AGENT_SET_SCOPES(data) {
      const id = pairingIdOf(data);
      if (data.shared !== undefined) {
        if (data.shared !== true) throw new AgentSettingsError('BAD_REQUEST');
        const joined = await deps.pairings.followShared(id, mayWiden);
        if (!joined) throw new AgentSettingsError('BAD_REQUEST');
        if (joined.lost.includes('propose') || joined.lost.includes('phone')) await deps.cancelProposals?.(id);
        return { pairing: joined.view };
      }
      const asked = (data.scopes && typeof data.scopes === 'object' ? data.scopes : {}) as Record<string, unknown>;
      const view = await deps.pairings.setScopes(id, data.scopes, mayWiden);
      if (!view) throw new AgentSettingsError('BAD_REQUEST');
      // A payment permission taken away ends what the pairing asked under it: a request already
      // on the phone is not approved after the owner said the pairing may no longer ask.
      if (asked['propose'] === false || asked['phone'] === false) await deps.cancelProposals?.(id);
      return { pairing: view };
    },

    /**
     * The open wallet's permissions for all apps: what a newly paired app starts with, and what
     * every app of the wallet holds that was not given its own. Only for the open, unlocked wallet
     * the connector serves, since the set is that wallet's. Taking from it works whatever the flag
     * and the switch say; giving it more is giving every follower more, and the next app too, so
     * it passes the rules of giving one pairing more.
     *
     * The page names the wallet whose settings it showed, as it does for the limits: a save that
     * was on its way while another window switched wallets changes nothing of the wallet open
     * now. `scopes` names the permissions the owner changed, and only those change.
     */
    async AGENT_SET_SHARED_SCOPES(data) {
      const wallet = deps.unlockedWallet();
      if (!wallet || wallet.unserved || wallet.id !== data.walletId) throw new AgentSettingsError('WRONG_WALLET');
      const result = await deps.pairings.setSharedScopes({ id: wallet.id, key: wallet.key }, data.scopes, mayWiden, async (now, next) => {
        await givingAllowed(now, next);
        // Read last: still the wallet this change was asked for.
        const open = deps.unlockedWallet();
        if (!open || open.id !== wallet.id || open.key !== wallet.key) throw new AgentSettingsError('WRONG_WALLET');
      });
      if (!result) throw new AgentSettingsError('BAD_REQUEST');
      for (const id of result.lostPropose) await deps.cancelProposals?.(id);
      return { scopes: result.scopes, changed: result.changed };
    },

    /**
     * The owner names a paired app, or takes its name away (empty). Only a Gero page sends this:
     * an assistant can neither set its own name nor read it, and the name is what a request on the
     * owner's phone says asked for a payment. Any listed pairing, like Remove: a name gives nothing.
     */
    async AGENT_SET_NAME(data) {
      const id = pairingIdOf(data);
      if ((await deps.routeFlagOn?.()) !== true) throw new AgentSettingsError('NOT_AVAILABLE');
      const name = pairingName(data.name);
      if (name === null) throw new AgentSettingsError('BAD_NAME');
      const view = await deps.pairings.setName(id, name);
      if (!view) throw new AgentSettingsError('BAD_REQUEST');
      return { pairing: view };
    },

    async AGENT_RESEARCH(data) {
      if (!deps.research || !(await deps.flagOn()) || !(await deps.switchOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      const wallet = deps.unlockedWallet();
      if (!wallet || wallet.unserved || wallet.id !== (data as Record<string, unknown>)['walletId']) throw new AgentSettingsError('WRONG_WALLET');
      return deps.research(data);
    },

    /**
     * The owner's answer to a proposal, and their limits. Only for the open, unlocked wallet the
     * connector serves, while the connector is on: with it off nothing can be approved, and an
     * open proposal ends by itself.
     */
    async AGENT_PROPOSALS(data) {
      if (!deps.proposals || !(await deps.flagOn()) || !(await deps.switchOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      const wallet = deps.unlockedWallet();
      if (!wallet || wallet.unserved || wallet.id !== (data as Record<string, unknown>)['walletId']) throw new AgentSettingsError('WRONG_WALLET');
      // A setting for one app (its own limits, its own "Ask me on") is taken only for a live
      // pairing of this wallet.
      const app = data.pairingId;
      if (app !== undefined) {
        const pairing = isPairingId(app) ? await deps.pairings.get(app) : null;
        if (!pairing || !namesWallet(pairing, wallet)) throw new AgentSettingsError('BAD_REQUEST');
      }
      return deps.proposals(data as Record<string, unknown>);
    },

    async AGENT_ACTIVITY(data) {
      const id = pairingIdOf(data);
      return { entries: await deps.activity.list(id) };
    },

    /**
     * A page wrote the flag mirror (featureFlagsStore): open or close the connections to match.
     * It carries nothing and changes nothing by itself; the worker reads the mirror.
     */
    async AGENT_REFRESH() {
      await deps.refresh();
      return {};
    },
  };
}
