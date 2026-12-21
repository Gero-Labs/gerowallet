import { computed, onMounted, ref, watch } from 'vue';
import { getDropBalances, type DropBalances } from '@/api/drops-api';
import { formatTokenQuantity } from '@/shared/utils/format';
import { walletStore } from '@/stores/walletStore';
import { geroDropsAvailable } from '@/modules/earn/earnAvailability';

/** A base-unit quantity in the token's own decimals, for display. */
export function dropTokenAmount(quantity: bigint, decimals: number): string {
  return formatTokenQuantity(Number(quantity) / 10 ** decimals, decimals);
}

export interface ClaimableRow {
  id: number;
  name: string;
  amount: string;
}

/** The projects with something to claim, in the order Nexus lists them. */
export function claimableRows(balances: DropBalances | null): ClaimableRow[] {
  return (balances?.projects ?? [])
    .filter((p) => p.total > 0n)
    .map((p) => ({ id: p.projectId, name: p.name, amount: dropTokenAmount(p.total, p.decimals) }));
}

export type DropsClaimableStatus = 'off' | 'loading' | 'none' | 'ready' | 'error';

/**
 * What the logged wallet can claim from Gero Drops, read once when shown and again when the wallet
 * changes: for screens that only show it (the Earn hub). Asks nothing while Gero Drops is not
 * available for the wallet's chain and network.
 */
export function useDropsClaimable() {
  const balances = ref<DropBalances | null>(null);
  const status = ref<DropsClaimableStatus>('off');
  let request = 0;

  const stakeAddress = computed(() => {
    const value = walletStore.loggedWallet?.stakeAddress;
    return typeof value === 'string' ? value : '';
  });
  const network = computed(() => {
    const value = walletStore.loggedWallet?.network;
    return typeof value === 'string' ? value : '';
  });

  async function load(): Promise<void> {
    const wallet = walletStore.loggedWallet;
    const mine = ++request;
    balances.value = null;
    if (!geroDropsAvailable(wallet?.chain, wallet?.network) || !stakeAddress.value || !network.value) {
      status.value = 'off';
      return;
    }
    status.value = 'loading';
    try {
      const read = await getDropBalances(stakeAddress.value, network.value);
      // A later wallet's answer wins: an earlier request that returns last is dropped.
      if (mine !== request) return;
      balances.value = read;
      status.value = claimableRows(read).length > 0 ? 'ready' : 'none';
    } catch {
      if (mine !== request) return;
      status.value = 'error';
    }
  }

  const rows = computed(() => claimableRows(balances.value));

  onMounted(() => { void load(); });
  // The network too, so the read never depends on stake addresses being network-specific.
  watch([stakeAddress, network], () => { void load(); });

  return { status, rows };
}
