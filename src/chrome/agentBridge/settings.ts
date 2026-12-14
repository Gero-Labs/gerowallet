/**
 * The settings requests a Gero page sends about the connector (`AGENT_BRIDGE_MESSAGES`, extension
 * pages only). Pure over its dependencies so the rules are testable: the pairing code leaves the
 * worker once, in the answer to AGENT_PAIR_START, and no answer carries a pairing key.
 */
import type { AgentBridgeMessage } from '../agentBridgeMessages';
import type { ActivityLog } from './activity';
import type { AgentBridge } from './bridge';
import { AGENT_BRIDGE_NETWORKS, MIN_BRIDGE_VERSION, RECOMMENDED_BRIDGE_VERSION } from './config';
import type { LinkState } from './link';
import type { PairingStore } from './pairings';
import { isPairingId } from './protocol';

export interface AgentSettingsDeps {
  pairings: PairingStore;
  activity: ActivityLog;
  bridge: AgentBridge;
  flagOn: () => Promise<boolean>;
  switchOn: () => Promise<boolean>;
  setSwitch: (on: boolean) => Promise<void>;
  /** The logged wallet's id when it is unlocked, else null. */
  unlockedWalletId: () => number | null;
  /** Connection state per pairing id. */
  linkStates: () => Record<string, LinkState>;
  /** Opens or closes bridge connections to match the gates. */
  refresh: () => Promise<void>;
  /** Closes one pairing's connection (or every one) and dials again. */
  restart: (pairingId?: string) => Promise<void>;
}

export class AgentSettingsError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Data = { id?: unknown; enabled?: unknown; scopes?: unknown };

function pairingIdOf(data: Data): string {
  if (!isPairingId(data.id)) throw new AgentSettingsError('BAD_REQUEST');
  return data.id;
}

export function createAgentSettings(deps: AgentSettingsDeps): Record<AgentBridgeMessage, (data: Data) => Promise<unknown>> {
  return {
    async AGENT_STATUS() {
      const [flag, enabled, pairings] = await Promise.all([deps.flagOn(), deps.switchOn(), deps.pairings.list()]);
      const states = deps.linkStates();
      return {
        flag,
        enabled,
        connected: Object.values(states).includes('connected'),
        pairings: pairings.map(pairing => ({ ...pairing, link: states[pairing.id] ?? 'waiting' })),
        networks: [...AGENT_BRIDGE_NETWORKS],
        bridge: { min: MIN_BRIDGE_VERSION, recommended: RECOMMENDED_BRIDGE_VERSION },
      };
    },

    async AGENT_SET_ENABLED(data) {
      if (typeof data.enabled !== 'boolean') throw new AgentSettingsError('BAD_REQUEST');
      if (data.enabled && !(await deps.flagOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      await deps.setSwitch(data.enabled);
      await deps.refresh();
      return { enabled: data.enabled };
    },

    async AGENT_PAIR_START() {
      if (!(await deps.flagOn())) throw new AgentSettingsError('NOT_AVAILABLE');
      if (!(await deps.switchOn())) throw new AgentSettingsError('NOT_ENABLED');
      const walletId = deps.unlockedWalletId();
      const created = await deps.pairings.create(walletId);
      if (!created.ok) throw new AgentSettingsError(created.code);
      await deps.refresh();
      return { pairing: created.view, code: created.code };
    },

    async AGENT_REMOVE_PAIRING(data) {
      const id = pairingIdOf(data);
      await deps.pairings.remove(id);
      await deps.activity.clear(id);
      deps.bridge.forget(id);
      // The removed pairing's connection ends now.
      await deps.restart(id);
      return { removed: id };
    },

    async AGENT_SET_SCOPES(data) {
      const id = pairingIdOf(data);
      const view = await deps.pairings.setScopes(id, data.scopes);
      if (!view) throw new AgentSettingsError('BAD_REQUEST');
      return { pairing: view };
    },

    async AGENT_ACTIVITY(data) {
      const id = pairingIdOf(data);
      return { entries: await deps.activity.list(id) };
    },
  };
}
