import { resolveCAIP2Chain, resolveGeroChain } from './chainUtils';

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
  | 'NO_WALLET'
  | 'REQUIRED_OTHER_CHAIN'
  | 'NO_MATCHING_CHAIN';

export interface ProposalAssessment {
  chains: RequestedChain[];
  activeChain: string | null;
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
      label: info ? `${info.chain} ${info.network}` : id,
    });
  };

  for (const [key, namespace] of entries(proposal?.requiredNamespaces)) {
    const chains = namespaceChains(key, namespace);
    if (chains.length === 0) add(key, true);
    for (const chain of chains) add(chain, true);
  }
  for (const [key, namespace] of entries(proposal?.optionalNamespaces)) {
    for (const chain of namespaceChains(key, namespace)) add(chain, false);
  }

  const chains = [...byId.values()];
  const required = chains.filter(c => c.required);
  let reason: ProposalBlockReason | null = null;
  if (chains.length === 0) reason = 'NO_CHAINS';
  else if (required.some(c => !c.supported)) reason = 'REQUIRED_UNSUPPORTED';
  else if (!activeChain) reason = 'NO_WALLET';
  else if (required.some(c => !c.active)) reason = 'REQUIRED_OTHER_CHAIN';
  else if (!chains.some(c => c.active)) reason = 'NO_MATCHING_CHAIN';

  return { chains, activeChain, canApprove: reason === null, reason };
}

export interface ProposalMessage {
  key: string;
  params: Record<string, string>;
}

export function proposalBlockMessage(assessment: ProposalAssessment): ProposalMessage | null {
  const names = (list: RequestedChain[]) => list.map(c => c.label).join(', ');
  const required = assessment.chains.filter(c => c.required);
  const active = assessment.activeChain ? resolveGeroChain(assessment.activeChain) : undefined;
  const activeLabel = active ? `${active.chain} ${active.network}` : assessment.activeChain ?? '';
  switch (assessment.reason) {
    case null: return null;
    case 'NO_CHAINS': return { key: 'walletConnect.block.noChains', params: {} };
    case 'REQUIRED_UNSUPPORTED': return { key: 'walletConnect.block.requiredUnsupported', params: { chains: names(required.filter(c => !c.supported)) } };
    case 'NO_WALLET': return { key: 'walletConnect.block.noWallet', params: {} };
    case 'REQUIRED_OTHER_CHAIN': return { key: 'walletConnect.block.requiredOtherChain', params: { chains: names(required.filter(c => !c.active)) } };
    case 'NO_MATCHING_CHAIN': return { key: 'walletConnect.block.noMatchingChain', params: { chain: activeLabel } };
  }
}
