<template>
  <!-- History › Tax for a vault: the shared Tax view (`TaxPanel`), with the vault's stake script's
       address and its locally held transaction metadata. -->
  <TaxPanel
    subject="vault"
    :wallet="wallet"
    :others="others"
    :metadata="metadata"
    :transport="transport"
    :now="now"
    :debounce-ms="debounceMs"
    :save="save"
    @view="emit('view', $event)"
  >
    <template #transaction="{ txHash }">
      <VaultHistoryNotes
        :key="txHash"
        :notes="notes.get(txHash) ?? []"
        :tx-hash="txHash"
        :wallet-id="walletId"
        :vault-id="record.vaultId"
        :owner-name="ownerName"
        :can-add="canAddNote && walletId !== undefined"
        @added="emit('note-added')"
      />
    </template>
  </TaxPanel>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { HistoryProposal } from '@/modules/gerovault/history/historyDisplay';
import { metadataOf, type TransactionMetadata } from '@/modules/gerovault/history/transactionMetadata';
import type { LedgerEntry } from '@/modules/gerovault/history/ledger';
import VaultHistoryNotes from '@/modules/gerovault/history/VaultHistoryNotes.vue';
import type { NoteView } from '@/modules/gerovault/proposals/proposalClient';
import type { TaxMetadata } from '@/modules/tax/taxCsv';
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
  ledger?: ReadonlyMap<string, Pick<LedgerEntry, 'publicMessage'>>;
  notes?: ReadonlyMap<string, readonly NoteView[]>;
  walletId?: number;
  ownerName?: (credential: string) => string;
  canAddNote?: boolean;
  /** Tests hand these in. */
  transport?: TaxTransport;
  now?: () => number;
  debounceMs?: number;
  save?: (bytes: Uint8Array, fileName: string) => void;
}>(), {
  others: () => [], proposals: () => new Map(), notes: () => new Map(), ledger: () => new Map(),
  walletId: undefined, ownerName: (credential: string) => credential.slice(0, 8), canAddNote: false,
  transport: undefined, now: undefined, save: undefined, debounceMs: undefined,
});
const emit = defineEmits<{ view: [view: HistoryView]; 'note-added': [] }>();

const { t } = useTranslation();
const wallet = computed<TaxOwnWallet>(() => ({
  id: props.record.vaultId,
  name: props.record.name ? displayLabel(props.record.name) : t('gerovault.vault.title'),
  network: props.record.network,
  stakeAddress: vaultStakeAddress(props.record),
}));
const others = computed<readonly TaxWallet[]>(() => props.others.map(o => ({ id: o.vaultId, name: o.name, stakeAddress: o.stakeAddress })));
const metadata = computed<TaxMetadata | undefined>(() => {
  const stake = wallet.value.stakeAddress;
  if (!stake) return undefined;
  const byTx = new Map<string, TransactionMetadata>();
  for (const hash of new Set([...props.proposals.keys(), ...props.notes.keys()])) {
    const data = metadataOf(props.proposals.get(hash), props.notes.get(hash), props.ownerName);
    if (data.memo || data.reference || data.notes) byTx.set(hash, data);
  }
  const publicMessages = new Map<string, readonly string[]>();
  for (const [hash, entry] of props.ledger) {
    if (entry.publicMessage?.length) publicMessages.set(hash.toLowerCase(), entry.publicMessage);
  }
  return { wallet: stake, byTx, publicMessages };
});
</script>
