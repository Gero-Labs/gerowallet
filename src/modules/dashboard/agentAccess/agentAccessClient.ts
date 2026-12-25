/**
 * The page side of the AI assistant connector's settings (`AGENT_BRIDGE_MESSAGES`, worker in
 * `src/chrome/agentBridge/settings.ts`). The pairing code arrives once, in `pair()`'s answer.
 */
import { Messaging } from '@/chrome/messaging';
import type { Comparison, MarketAsset, MarketReport } from '@/chrome/agentBridge/market';
import type { Checkout } from '@/services/agent/x402';
import type { AgentBridgeMessage } from '@/chrome/agentBridgeMessages';
import type { ActivityEntry } from '@/chrome/agentBridge/activity';
import type { LinkState } from '@/chrome/agentBridge/link';
import type { AgentScopes, PairingView } from '@/chrome/agentBridge/pairings';
import type { ProposalLimits, ProposalView, RouteView } from '@/chrome/agentBridge/proposals';
import type { AskMode } from '@/chrome/agentBridge/route';

/** What the worker answers to every proposal action of the owner (`proposals.ts` `owner`). */
export interface ProposalsState {
  /** The proposals flag, as the worker reads it. */
  flag: boolean;
  /** Whether a request can be approved for the open wallet at all (a software wallet). */
  supported: boolean;
  /** Whether the spending password can approve. False for a PassKey wallet, which has none. */
  password: boolean;
  /** A PassKey wallet may approve here with a PassKey prompt (the approval route is on). */
  passkey?: boolean;
  proposals: ProposalView[];
  /** The owner's limits. Null with `limitsUnreadable`: a stored entry that cannot be read. */
  limits: ProposalLimits | null;
  limitsUnreadable: boolean;
  /** `required`: the spending password is not offered. `unknown`: because the wallet's signing settings could not be read. */
  phone: { available: boolean; required: boolean; unknown: boolean };
  /** The setting "Ask me on", while the approval route is on; absent or null while it is off. */
  route?: RouteView | null;
}

export interface AgentAccessStatus {
  flag: boolean;
  enabled: boolean;
  connected: boolean;
  /** The open, unlocked wallet: only its pairings can be given more to read. Null: none. */
  walletId: number | null;
  /** Whether a pairing can be made for the open wallet (unlocked, on a served chain and network). */
  canPair: boolean;
  pairings: (PairingView & { link: LinkState })[];
  networks: string[];
  /** The bridge versions the worker accepts (`min`) and asks people to install (`recommended`). */
  bridge: { min: string; recommended: string };
  /** A phone can be asked to approve for the open wallet: remote signing is on and a signing device is paired. */
  phoneApproval?: boolean;
  /** The approval route is on: a paired app can be given a name (and `pairings[].name` is told). */
  naming?: boolean;
  /** And the open wallet's phone shows a request in full, so one for any address may go straight to it. */
  phoneShowsRequests?: boolean;
}

export class AgentAccessError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Send = (request: { method: AgentBridgeMessage; data: Record<string, unknown> }) => Promise<unknown>;

export function createAgentAccessClient(send: Send = request => Messaging.sendToBackgroundFromOptions(request)) {
  async function call<T>(method: AgentBridgeMessage, data: Record<string, unknown> = {}): Promise<T> {
    const response = await send({ method, data }).catch(() => undefined) as { data?: { success?: boolean; result?: unknown; error?: unknown } } | undefined;
    const answer = response?.data;
    if (!answer || typeof answer.success !== 'boolean') throw new AgentAccessError('UNAVAILABLE');
    if (!answer.success) throw new AgentAccessError(typeof answer.error === 'string' ? answer.error : 'SERVER');
    return answer.result as T;
  }
  return {
    assets: (walletId: number) => call<MarketAsset[]>('AGENT_RESEARCH', { walletId, action: 'assets' }),
    compare: (walletId: number, pair: Comparison) => call<MarketReport>('AGENT_RESEARCH', { walletId, action: 'compare', pair }),
    checkout: (walletId: number, action: 'checkout' | 'inspect' | 'cancel' | 'redeem' | 'acknowledge' | 'limit',
      fields: { url?: string; txId?: string; reviewId?: string; witnesses?: string; limit?: string | null } = {}) =>
      call<Checkout>('AGENT_RESEARCH', { walletId, action, ...fields }),
    proposals: (walletId: number, action: 'list' | 'approve' | 'phone' | 'reject' | 'limits' | 'askOn' | 'witness',
      fields: { proposalId?: string; reviewId?: string; password?: string; limits?: ProposalLimits; mode?: AskMode | null; witnessSetCbor?: string } = {}) =>
      call<ProposalsState>('AGENT_PROPOSALS', { walletId, action, ...fields }),
    /** The bytes the worker stored for a PassKey wallet's open request, for the page to sign with a PassKey prompt. */
    proposalBytes: (walletId: number, fields: { proposalId: string; reviewId: string }) =>
      call<{ txCbor: string }>('AGENT_PROPOSALS', { walletId, action: 'transaction', ...fields }),
    status: () => call<AgentAccessStatus>('AGENT_STATUS'),
    setEnabled: (enabled: boolean) => call<{ enabled: boolean }>('AGENT_SET_ENABLED', { enabled }),
    pair: () => call<{ pairing: PairingView; code: string }>('AGENT_PAIR_START'),
    remove: (id: string) => call<{ removed: string }>('AGENT_REMOVE_PAIRING', { id }),
    setScopes: (id: string, scopes: Partial<AgentScopes>) => call<{ pairing: PairingView }>('AGENT_SET_SCOPES', { id, scopes }),
    /** Names a paired app, or takes its name away (empty). */
    setName: (id: string, name: string) => call<{ pairing: PairingView }>('AGENT_SET_NAME', { id, name }),
    activity: (id: string) => call<{ entries: ActivityEntry[] }>('AGENT_ACTIVITY', { id }),
  };
}
