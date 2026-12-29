import { getSupportedEvents, getSupportedMethods, resolveCAIP2Chain, resolveGeroChain } from './chainUtils';

// Display names only. Support is decided exclusively by resolveGeroChain.
const networkNames = new Map<string, string>([
  ['eip155:1', 'Ethereum'], ['eip155:10', 'OP Mainnet'], ['eip155:56', 'BNB Smart Chain'],
  ['eip155:100', 'Gnosis'], ['eip155:137', 'Polygon'], ['eip155:250', 'Fantom'],
  ['eip155:324', 'ZKsync Era'], ['eip155:8453', 'Base'], ['eip155:42161', 'Arbitrum One'],
  ['eip155:43114', 'Avalanche'], ['eip155:59144', 'Linea'], ['eip155:11155111', 'Sepolia'],
]);

export interface SessionProposal extends ProposalLike {
  id: number;
  proposer?: { metadata?: { name?: string; url?: string; icons?: string[] } };
  wcVerify?: unknown;
}

export interface ProposalNamespace {
  chains?: unknown;
  methods?: unknown;
  events?: unknown;
}

export type ProposalNamespaces = Record<string, ProposalNamespace | null | undefined>;

export interface ProposalLike {
  requiredNamespaces?: ProposalNamespaces | null;
  optionalNamespaces?: ProposalNamespaces | null;
}

export interface ActiveWalletLike {
  chain?: string;
  network?: string;
}

export interface RequestedChain {
  id: string;
  required: boolean;
  supported: boolean;
  active: boolean;
  label: string;
}

export type ProposalBlockReason =
  | 'NO_CHAINS'
  | 'REQUIRED_UNSUPPORTED'
  | 'MULTIPLE_REQUIRED'
  | 'UNSUPPORTED_CAPABILITY'
  | 'NO_SUPPORTED_NETWORK'
  | 'NO_WALLET'
  | 'REQUIRED_OTHER_CHAIN'
  | 'NO_MATCHING_CHAIN';

export interface ProposalAssessment {
  chains: RequestedChain[];
  activeChain: string | null;
  missingCapabilities: string[];
  canApprove: boolean;
  reason: ProposalBlockReason | null;
}

function namespaceChains(key: string, namespace: ProposalNamespace | null | undefined): string[] {
  const out: string[] = [];
  if (key.includes(':')) out.push(key);
  const listed = namespace && typeof namespace === 'object' ? namespace.chains : undefined;
  if (Array.isArray(listed)) {
    for (const chain of listed) if (typeof chain === 'string' && chain) out.push(chain);
  }
  return out;
}

function entries(namespaces: ProposalNamespaces | null | undefined): Array<[string, ProposalNamespace | null | undefined]> {
  return namespaces && typeof namespaces === 'object' ? Object.entries(namespaces) : [];
}

export function assessProposal(
  proposal: ProposalLike | null | undefined,
  wallet: ActiveWalletLike | null | undefined,
): ProposalAssessment {
  const activeChain = wallet?.chain && wallet.network
    ? resolveCAIP2Chain(wallet.chain, wallet.network) ?? null
    : null;

  const byId = new Map<string, RequestedChain>();
  const add = (id: string, required: boolean) => {
    const known = byId.get(id);
    if (known) {
      known.required ||= required;
      return;
    }
    const info = resolveGeroChain(id);
    byId.set(id, {
      id,
      required,
      supported: !!info,
      active: !!activeChain && id === activeChain,
      label: info ? `${info.chain} ${info.network}` : networkNames.get(id) ?? id,
    });
  };

  const missing = new Set<string>();
  const check = (requested: unknown, supported: string[]) => {
    if (!Array.isArray(requested)) return;
    for (const item of requested) {
      if (typeof item === 'string' && !supported.includes(item)) missing.add(item);
    }
  };
  for (const [key, namespace] of entries(proposal?.requiredNamespaces)) {
    const chains = namespaceChains(key, namespace);
    if (chains.length === 0) add(key, true);
    for (const chain of chains) {
      add(chain, true);
      const info = resolveGeroChain(chain);
      if (!info) continue;
      check(namespace?.methods, getSupportedMethods(info.chain));
      check(namespace?.events, getSupportedEvents(info.chain));
    }
  }
  for (const [key, namespace] of entries(proposal?.optionalNamespaces)) {
    for (const chain of namespaceChains(key, namespace)) add(chain, false);
  }

  const chains = [...byId.values()];
  const required = chains.filter(c => c.required);
  let reason: ProposalBlockReason | null = null;
  if (chains.length === 0) reason = 'NO_CHAINS';
  else if (required.some(c => !c.supported)) reason = 'REQUIRED_UNSUPPORTED';
  else if (required.length > 1) reason = 'MULTIPLE_REQUIRED';
  else if (missing.size) reason = 'UNSUPPORTED_CAPABILITY';
  else if (!chains.some(c => c.supported)) reason = 'NO_SUPPORTED_NETWORK';
  else if (!activeChain) reason = 'NO_WALLET';
  else if (required.some(c => !c.active)) reason = 'REQUIRED_OTHER_CHAIN';
  else if (!chains.some(c => c.active)) reason = 'NO_MATCHING_CHAIN';

  return { chains, activeChain, missingCapabilities: [...missing], canApprove: reason === null, reason };
}

export interface ProposalMessage {
  key: string;
  params: Record<string, string>;
}

export function proposalBlockMessage(assessment: ProposalAssessment): ProposalMessage | null {
  const names = (list: RequestedChain[]) => list.map(c => c.label).join(', ');
  const required = assessment.chains.filter(c => c.required);
  const offered = names(assessment.chains.filter(c => c.supported));
  switch (assessment.reason) {
    case null: return null;
    case 'NO_CHAINS': return { key: 'walletConnect.block.noChains', params: {} };
    case 'REQUIRED_UNSUPPORTED': {
      const unsupported = required.filter(c => !c.supported);
      if (unsupported.some(c => c.label === c.id)) return { key: 'walletConnect.block.unknownRequired', params: {} };
      return { key: 'walletConnect.block.requiredUnsupported', params: { chains: names(unsupported) } };
    }
    case 'MULTIPLE_REQUIRED': return { key: 'walletConnect.block.multipleRequired', params: { chains: names(required) } };
    case 'UNSUPPORTED_CAPABILITY': return { key: 'walletConnect.block.unsupportedCapability', params: {} };
    case 'NO_SUPPORTED_NETWORK': return { key: 'walletConnect.block.noSupportedNetwork', params: {} };
    case 'NO_WALLET': return { key: 'walletConnect.block.noWallet', params: { chains: required.length ? names(required) : offered } };
    case 'REQUIRED_OTHER_CHAIN': return { key: 'walletConnect.block.requiredOtherChain', params: { chains: names(required.filter(c => !c.active)) } };
    case 'NO_MATCHING_CHAIN': return { key: 'walletConnect.block.noMatchingChain', params: { chains: offered } };
  }
}
