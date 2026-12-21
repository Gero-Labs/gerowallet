/**
 * Which chains a WalletConnect session proposal asks for, and whether the active
 * wallet may approve it. One rule for every surface: the popup
 * (WCSessionProposal.vue), the side panel (DAppOverlay.vue) and the worker
 * (background.ts onSessionProposal, WalletConnectService.approveSession).
 *
 * A proposal can be approved only when
 *   1. every REQUIRED chain is one Gero supports AND the active wallet serves
 *      (a session holds one wallet's account on one chain), and
 *   2. at least one requested chain, required or optional, is the active
 *      wallet's own chain and network.
 * Optional chains the wallet does not serve are left out of the session ("not
 * connected"); they never block it.
 *
 * Two shapes the old views got wrong:
 * - A chain can be given as the namespace key itself (`"eip155:1": {…}`, no
 *   `chains`), as CAIP-25 allows.
 * - Required and optional namespaces can share a key (`cip34` in both). They are
 *   read separately, never merged by key, so an optional entry cannot hide a
 *   required one.
 *
 * Since @walletconnect/sign-client 2.21 a dApp's `connect()` moves its required
 * namespaces into the optional ones and sends `requiredNamespaces: {}` (2.26.1 is
 * installed here). Such a proposal requires nothing, and rule 2 alone decides.
 * Older dApps still send required namespaces, and rule 1 holds them.
 *
 * Pure: no SDK, no store, so pages import it without WalletKit.
 */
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
  /** The CAIP-2 id, or a required namespace's key when it names no chain. */
  id: string;
  required: boolean;
  /** Gero knows this chain (resolveGeroChain). */
  supported: boolean;
  /** It is the active wallet's chain and network: the one chain a session can hold. */
  active: boolean;
  /** "Cardano Mainnet" for a supported chain, the id otherwise. */
  label: string;
}

export type ProposalBlockReason =
  /** The proposal names no chain at all. */
  | 'NO_CHAINS'
  /** A required chain is one Gero does not support (eip155, solana, …). */
  | 'REQUIRED_UNSUPPORTED'
  /** No wallet is active, or its chain has no WalletConnect support (Midnight, Solana). */
  | 'NO_WALLET'
  /** A required chain is supported, but not the active wallet's chain and network. */
  | 'REQUIRED_OTHER_CHAIN'
  /** No requested chain is the active wallet's chain and network. */
  | 'NO_MATCHING_CHAIN';

export interface ProposalAssessment {
  chains: RequestedChain[];
  /** The active wallet's CAIP-2 chain, if WalletConnect can serve it. */
  activeChain: string | null;
  canApprove: boolean;
  reason: ProposalBlockReason | null;
}

/** The chains one namespace entry names: its key when that is a chain, plus `chains`. */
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
    // A required namespace that names no chain cannot be met: keep it as a requirement.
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

/**
 * Why Approve is off, as an i18n key and its placeholders, or null when it is on.
 * Chain names are product names ("Cardano Mainnet") or CAIP-2 ids, never translated.
 */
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
