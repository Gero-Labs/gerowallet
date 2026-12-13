/**
 * Vault rows of the bell's "Needs you" section that no longer need anything (GeroVault): an
 * invitation accepted, declined or expired, a setup already approved, a proposal signed, submitted
 * or closed. The row is set once, when its push arrives, so without this it stayed there after the
 * owner answered. Each row is asked again of the service that owns it. A row whose answer is
 * unknown stays as it is: a proposal of a vault this device cannot read, or a lookup that failed.
 * An invitation this device no longer holds is not unknown: it waits for nothing, and leaves.
 *
 * Background only.
 */
import type { NotifyInboxItem, NotifyStore } from './notifyStore';

export interface VaultInboxLookups {
  /** The invitation (`x.ref`) still waits for this device, or null when unknown. */
  invite(ref: unknown): Promise<boolean | null>;
  /** The proposal, or the DRep key asked for (`governance`), still waits for this owner, or null. */
  proposal(vaultId: unknown, proposalId: unknown, governance: boolean): Promise<boolean | null>;
}

async function stillNeeded(item: NotifyInboxItem, lookups: VaultInboxLookups): Promise<boolean | null> {
  const x = item.x ?? {};
  if (item.t === 'vault_invite' || item.t === 'vault_setup_state') return x['ref'] === undefined ? null : lookups.invite(x['ref']);
  if (item.t === 'vault_proposal') return x['vaultId'] === undefined ? null : lookups.proposal(x['vaultId'], x['proposalId'], x['vaultTab'] === 'governance');
  return null;
}

/** Moves the vault rows that were answered out of "Needs you". Returns how many moved. */
export async function settleVaultInbox(
  store: Pick<NotifyStore, 'getInbox' | 'settleInbox'>,
  lookups: VaultInboxLookups,
  log: (message: string) => void = () => undefined,
): Promise<number> {
  const rows = (await store.getInbox()).filter((i) => i.needsYou && i.d === 'vault');
  const settled: string[] = [];
  for (const row of rows) {
    let needed: boolean | null;
    try {
      needed = await stillNeeded(row, lookups);
    } catch (error) {
      log(`vault inbox settle: ${String(error)}`);
      needed = null;
    }
    if (needed === false) settled.push(row.e);
  }
  if (settled.length > 0) await store.settleInbox(settled);
  return settled.length;
}
