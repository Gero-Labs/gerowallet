/**
 * The agent connector's settings requests (`agentBridge/`). Every one is extension-page-only
 * (`senderTrust.ts`): they make or remove a pairing, change what it may read, show its activity,
 * or (`AGENT_REFRESH`) have the worker read its gates again after a page wrote the flag mirror.
 * Kept free of imports so `senderTrust.ts` and `featureFlagsStore.ts` can use them.
 */
export const AGENT_BRIDGE_MESSAGES = [
  'AGENT_STATUS',
  'AGENT_SET_ENABLED',
  'AGENT_PAIR_START',
  'AGENT_REMOVE_PAIRING',
  'AGENT_SET_SCOPES',
  'AGENT_ACTIVITY',
  'AGENT_RESEARCH',
  'AGENT_REFRESH',
] as const;

export type AgentBridgeMessage = (typeof AGENT_BRIDGE_MESSAGES)[number];
