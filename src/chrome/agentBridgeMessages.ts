/**
 * The agent connector's settings requests (`agentBridge/`). Every one is extension-page-only
 * (`senderTrust.ts`): they make or remove a pairing, change what it may read, or show its
 * activity. Kept free of imports so `senderTrust.ts` can list them.
 */
export const AGENT_BRIDGE_MESSAGES = [
  'AGENT_STATUS',
  'AGENT_SET_ENABLED',
  'AGENT_PAIR_START',
  'AGENT_REMOVE_PAIRING',
  'AGENT_SET_SCOPES',
  'AGENT_ACTIVITY',
] as const;

export type AgentBridgeMessage = (typeof AGENT_BRIDGE_MESSAGES)[number];
