/**
 * The agent connector's settings requests (`agentBridge/`). Every one is extension-page-only
 * (`senderTrust.ts`): they make, name or remove a pairing, change what it may read (or what every
 * app of the wallet may that was given no permissions of its own), show its activity,
 * (`AGENT_REFRESH`) have the worker read its gates again after a page wrote the flag mirror,
 * (`AGENT_WALLET_REMOVED`) have it forget a wallet that is being deleted, or (`AGENT_PROPOSALS`)
 * carry the owner's own answer to a payment an assistant proposed: approve, ask the phone, reject.
 * Kept free of imports so `senderTrust.ts` and `featureFlagsStore.ts` can use them.
 */
export const AGENT_BRIDGE_MESSAGES = [
  'AGENT_STATUS',
  'AGENT_SET_ENABLED',
  'AGENT_PAIR_START',
  'AGENT_REMOVE_PAIRING',
  'AGENT_SET_SCOPES',
  'AGENT_SET_SHARED_SCOPES',
  'AGENT_SET_NAME',
  'AGENT_ACTIVITY',
  'AGENT_RESEARCH',
  'AGENT_PROPOSALS',
  'AGENT_REFRESH',
  'AGENT_WALLET_REMOVED',
] as const;

export type AgentBridgeMessage = (typeof AGENT_BRIDGE_MESSAGES)[number];
