<template>
  <!-- History › Tax for a vault: the shared Tax view (`TaxPanel`), with the vault's stake script's
       address, its other vaults and its proposals' memos. -->
  <TaxPanel
    subject="vault"
    :wallet="wallet"
    :others="others"
    :proposals="proposals"
    :transport="transport"
    :now="now"
    :debounce-ms="debounceMs"
    :save="save"
    @view="emit('view', $event)"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { HistoryProposal } from '@/modules/gerovault/history/historyDisplay';
import TaxPanel from '@/modules/tax/TaxPanel.vue';
import type { HistoryView } from '@/modules/tax/HistoryViewSwitch.vue';
import type { TaxTransport } from '@/modules/tax/taxClient';
import type { TaxOwnWallet, TaxWallet } from '@/modules/tax/taxWallets';
import { vaultStakeAddress, type TaxVault } from './taxVaults';

defineOptions({ name: 'VaultTaxPanel' });

const props = withDefaults(defineProps<{
  record: Pick<VaultRecord, 'vaultId' | 'network' | 'name' | 'stakeScriptHash'>;
  /** Other mainnet vaults of this wallet the owner may read together with this one. */
  others?: readonly TaxVault[];
  /** Proposals by transaction (this device's): their memos title the rows. */
  proposals?: ReadonlyMap<string, HistoryProposal>;
  /** Tests hand these in. */
  transport?: TaxTransport;
  now?: () => number;
  debounceMs?: number;
  save?: (bytes: Uint8Array, fileName: string) => void;
}>(), { others: () => [], proposals: () => new Map(), transport: undefined, now: undefined, save: undefined, debounceMs: undefined });
const emit = defineEmits<{ view: [view: HistoryView] }>();

const { t } = useTranslation();
const wallet = computed<TaxOwnWallet>(() => ({
  id: props.record.vaultId,
  name: props.record.name ? displayLabel(props.record.name) : t('gerovault.vault.title'),
  network: props.record.network,
  stakeAddress: vaultStakeAddress(props.record),
}));
const others = computed<readonly TaxWallet[]>(() => props.others.map(o => ({ id: o.vaultId, name: o.name, stakeAddress: o.stakeAddress })));
</script>
