import type { Cardano } from '@cardano-sdk/core';
import type { TxDetailsRiskBadge } from '@/shared/components/TransactionDetailsCard.vue';
import type { TxApprovalSummary } from '@/shared/utils/txApprovalSummary';
import { lookalikeOf } from '@/shared/utils/assetIdentity';

export type ApprovalRisk = 'high' | 'medium';

export interface ApprovalRiskEvidence {
  /** The UTxO list misstated an input this transaction spends. */
  inputsMisreported: boolean;
  /** The wallet's own UTxOs, to tell a token it already holds from one this transaction brings. */
  ownUtxos: readonly Cardano.Utxo[];
  /** The token registry (`tokenMetadataStore.tokens`). */
  registry: Readonly<Record<string, unknown>>;
}

/**
 * The risk the wallet reads from the transaction itself, or null when it finds none. Cardano
 * Shield scores the site, the recipient and what the wallet gives and gets; it does not read
 * deposits, listings, certificates or copied token names, and it may not answer at all.
 *
 * High: everything Sign already waits for an acknowledgement on, and receiving a token that only
 * borrows a verified one's name. Medium: such a token paid out or minted, and a certificate for
 * someone else's stake key. A copied token the wallet already holds and gets back as change is
 * not a finding, or one spam token would flag every transaction.
 */
export function approvalRisk(summary: TxApprovalSummary | null, evidence: ApprovalRiskEvidence): ApprovalRisk | null {
  if (evidence.inputsMisreported) return 'high';
  if (!summary) return null;
  if (summary.bodyNetworkMismatch || summary.outputNetworkMismatch
    || summary.requiresForeignValueAck || summary.requiresMarketAck) return 'high';

  const isCopy = ({ unit, label }: { unit: string; label: string }) => lookalikeOf(unit, label, evidence.registry) !== null;
  const copies = (own: boolean) => (summary.outputs ?? [])
    .filter((output) => output.isOwn === own)
    .flatMap((output) => output.assets)
    .filter(isCopy);

  const received = copies(true);
  if (received.length > 0) {
    const held = new Set(evidence.ownUtxos.flatMap(([, output]) => [...(output.value.assets?.keys() ?? [])].map(String)));
    if (received.some(({ unit }) => !held.has(unit))) return 'high';
  }
  if (summary.hasForeignStakeCertificate || copies(false).length > 0
    || (summary.mints ?? []).some((mint) => !mint.isBurn && isCopy(mint))) return 'medium';
  return null;
}

const SEVERITY: Record<string, number> = { medium: 1, high: 2 };

/**
 * The badge an approval shows: Cardano Shield's, unless the wallet's own checks found something
 * worse. It only ever raises the risk, and says whose finding it is (`source`), so a verdict is
 * never put in Cardano Shield's mouth.
 */
export function approvalRiskBadge(shield: TxDetailsRiskBadge | null, own: ApprovalRisk | null): TxDetailsRiskBadge | null {
  if (!own || (SEVERITY[shield?.label ?? ''] ?? 0) >= SEVERITY[own]) return shield;
  return own === 'high'
    ? { color: 'var(--g-error)', icon: 'mdi-alert-octagon-outline', label: 'high', source: 'gero' }
    : { color: 'var(--g-warning)', icon: 'mdi-alert-outline', label: 'medium', source: 'gero' };
}
