/**
 * Funds that arrived at a closed-out vault (GV-91), for the notifications bell: the logged wallet's
 * accepted vaults this device saw closed (`closeOut.closedAt`) that hold a UTxO again. Read from
 * the chain when asked (the bell opening, a wallet switch), never polled.
 *
 * ONE shared state per page, as `useLegacyListings`. Only with the GeroVault flag on. A failed read
 * keeps what it had; a wallet switch empties the list at once.
 */
import { computed, ref } from 'vue';
import { vaultStore } from '@/db/vaultStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import { createVaultChainReader } from '@/modules/gerovault/chain/vaultChainReader';
import { vaultBaseAddress } from '@/modules/gerovault/spend/vaultSpendContext';
import type { VaultChainReader, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';

export interface ClosedVaultDeposit {
  readonly vaultId: string;
  readonly name?: string;
}

const deposits = ref<readonly ClosedVaultDeposit[]>([]);
const count = computed(() => deposits.value.length);
let forWallet: number | null = null;
let running: Promise<void> | null = null;

/** A migrated vault's old address is watched this long after it was seen emptied (GV-32). A closed-out one is watched for good. */
export const MIGRATION_WATCH_MS = 182 * 24 * 3600 * 1000;

export interface ClosedVaultDepositDeps {
  readonly now?: () => number;
  readonly store?: Pick<VaultStore, 'list'>;
  readonly reader?: (network: VaultNetwork) => Pick<VaultChainReader, 'utxos'>;
  readonly walletId?: () => number | null;
  readonly enabled?: () => boolean;
}

/** The closed vaults of the wallet that hold something again. */
export async function readClosedVaultDeposits(walletId: number, deps: ClosedVaultDepositDeps = {}): Promise<ClosedVaultDeposit[]> {
  const store = deps.store ?? vaultStore;
  const readerOf = deps.reader ?? ((network: VaultNetwork) => createVaultChainReader(network));
  const now = (deps.now ?? Date.now)();
  const closed = (await store.list(walletId, { status: 'accepted' })).filter((v: VaultRecord) => {
    const closedAt = v.closeOut?.closedAt;
    if (closedAt === undefined) return false;
    return v.closeOut?.toVaultId === undefined || now < closedAt + MIGRATION_WATCH_MS;
  });
  const found: ClosedVaultDeposit[] = [];
  for (const vault of closed) {
    try {
      const address = vaultBaseAddress(vault.network, vault.paymentScriptHash, vault.stakeScriptHash).bech32;
      if ((await readerOf(vault.network).utxos(address)).length > 0) found.push({ vaultId: vault.vaultId, ...(vault.name ? { name: vault.name } : {}) });
    } catch {
      // One vault's read failing never hides another's.
    }
  }
  return found;
}

export function useClosedVaultDeposits(deps: ClosedVaultDepositDeps = {}) {
  const walletIdOf = deps.walletId ?? (() => {
    const id = (walletStore.loggedWallet as { id?: unknown } | null | undefined)?.id;
    return typeof id === 'number' ? id : null;
  });
  const enabled = deps.enabled ?? (() => featureFlagsStore.isVaultsEnabled());

  async function refresh(): Promise<void> {
    const id = walletIdOf();
    if (id !== forWallet) {
      deposits.value = [];
      forWallet = id;
    }
    if (id === null || !enabled()) {
      deposits.value = [];
      return;
    }
    running ??= readClosedVaultDeposits(id, deps)
      .then(found => { if (forWallet === id) deposits.value = found; })
      .catch(() => undefined)
      .finally(() => { running = null; });
    await running;
  }

  return { deposits, count, refresh };
}
