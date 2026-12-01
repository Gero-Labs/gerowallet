<template>
  <!-- Export the vault's ledger (GV-45, the design canvas's "Vault: export the ledger"). -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="0" :persistent="busy" :title="$t('gerovault.export.title')" @close="close()">
    <div class="vault-export" data-test="vault-export">
      <p class="t-body-sm vault-export__text">{{ $t('gerovault.export.lead') }}</p>

      <div class="vault-export__field">
        <span class="t-body-sm vault-export__strong">{{ $t('gerovault.export.format') }}</span>
        <div class="vault-export__formats" role="radiogroup" :aria-label="$t('gerovault.export.format')">
          <button
            v-for="f in FORMATS"
            :key="f.id"
            type="button"
            role="radio"
            :aria-checked="format === f.id"
            class="vault-export__format"
            :class="{ 'vault-export__format--on': format === f.id }"
            :data-test="`vault-export-format-${f.id}`"
            @click="format = f.id"
          >
            <span class="t-body vault-export__strong">{{ $t(f.title) }}</span>
            <span class="t-caption">{{ $t(f.hint) }}</span>
          </button>
        </div>
      </div>

      <div class="glass-tier vault-export__options">
        <v-checkbox v-model="memos" density="compact" hide-details data-test="vault-export-memos">
          <template #label><span class="vault-export__opt"><span class="t-body vault-export__strong">{{ $t('gerovault.export.memos') }}</span><span class="t-caption">{{ $t('gerovault.export.memosHint') }}</span></span></template>
        </v-checkbox>
        <v-checkbox v-model="signers" density="compact" hide-details :disabled="format === 'koinly_csv'" data-test="vault-export-signers">
          <template #label><span class="vault-export__opt"><span class="t-body vault-export__strong">{{ $t('gerovault.export.signers') }}</span><span class="t-caption">{{ $t('gerovault.export.signersHint') }}</span></span></template>
        </v-checkbox>
        <v-checkbox v-model="notFinal" density="compact" hide-details data-test="vault-export-not-final">
          <template #label><span class="vault-export__opt"><span class="t-body vault-export__strong">{{ $t('gerovault.export.notFinal') }}</span><span class="t-caption">{{ $t('gerovault.export.notFinalHint') }}</span></span></template>
        </v-checkbox>
      </div>

      <!-- Pre-export summary. -->
      <div class="glass-tier vault-export__summary" data-test="vault-export-summary">
        <div class="vault-export__stats">
          <span v-for="s in stats" :key="s.key" class="vault-export__stat">
            <span class="t-label">{{ $t(s.key) }}</span>
            <span class="t-body-lg g-num" :data-test="`vault-export-${s.test}`">{{ s.value }}</span>
          </span>
        </div>
        <span v-if="more" class="t-caption" data-test="vault-export-more">{{ $t('gerovault.export.more') }}</span>
        <span class="t-caption">{{ $t('gerovault.export.unpriced') }}</span>
      </div>

      <GNote v-if="problem" tone="error" role="alert" data-test="vault-export-problem">{{ problem }}</GNote>

      <div class="vault-export__foot">
        <GButton tier="secondary" :disabled="busy" @click="close()">{{ $t('common.cancel') }}</GButton>
        <GButton tier="primary" :loading="busy" data-test="vault-export-download" @click="download()">
          {{ $t('gerovault.export.download', { ext: format === 'gero_json' ? '.json' : '.csv' }) }}
        </GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The ledger export (GV-45): the rows History shows, read on this device (`ledgerExport.ts`). Before
 * the file is written, every page of the vault's history is read (`loadAll`), so the file is never
 * a part of the ledger. Notes and who signed stay on this device unless the owner turns them on.
 */
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { downloadRecoveryFile } from '@/modules/gerovault/recovery/exportRecord';
import { tokenName } from '@/modules/gerovault/spend/display';
import type { HistoryProposal } from './historyDisplay';
import type { LedgerEntry } from './ledger';
import { exportFileName, exportRows, exportSummary, geroCsv, geroJson, koinlyCsv, type ExportFormat, type ExportOptions } from './ledgerExport';

defineOptions({ name: 'VaultExportDialog' });

const props = defineProps<{
  isOpen: boolean;
  vaultId: string;
  network: string;
  history: readonly VaultHistoryEntry[];
  entries: ReadonlyMap<string, LedgerEntry>;
  proposals: ReadonlyMap<string, HistoryProposal>;
  /** More history pages to read. */
  more: boolean;
  /** Reads every remaining page and waits for this device to read their transactions. */
  loadAll: () => Promise<void>;
  signerName: (credential: string) => string;
  tipHeight: number | null;
  /** A test hands the file in here instead of downloading it. */
  save?: (bytes: Uint8Array, fileName: string) => void;
  now?: () => number;
}>();
const emit = defineEmits<{ close: [] }>();

const FORMATS: readonly { id: ExportFormat; title: string; hint: string }[] = [
  { id: 'gero_csv', title: 'gerovault.export.geroCsv', hint: 'gerovault.export.geroCsvHint' },
  { id: 'gero_json', title: 'gerovault.export.geroJson', hint: 'gerovault.export.geroJsonHint' },
  { id: 'koinly_csv', title: 'gerovault.export.koinly', hint: 'gerovault.export.koinlyHint' },
];

const { t } = useTranslation();
const format = ref<ExportFormat>('gero_csv');
const memos = ref(false);
const signers = ref(false);
const notFinal = ref(true);
const busy = ref(false);
const problem = ref<string | null>(null);

const options = computed<ExportOptions>(() => ({ memos: memos.value, signers: signers.value && format.value !== 'koinly_csv', notFinal: notFinal.value }));
const rows = computed(() => exportRows(props.history, props.entries, props.proposals, props.tipHeight, options.value, props.signerName));
const stats = computed(() => {
  const s = exportSummary(rows.value);
  return [
    { key: 'gerovault.export.stat.total', test: 'total', value: s.total },
    { key: 'gerovault.export.stat.reconciled', test: 'reconciled', value: s.reconciled },
    { key: 'gerovault.export.stat.providerOnly', test: 'provider-only', value: s.providerOnly },
    { key: 'gerovault.export.stat.notSettled', test: 'not-settled', value: s.notSettled },
    { key: 'gerovault.export.stat.unpriced', test: 'unpriced', value: s.unpriced },
    { key: 'gerovault.export.stat.rolledBack', test: 'rolled-back', value: s.rolledBack },
  ];
});

async function download(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    await props.loadAll();
    const at = (props.now ?? Date.now)();
    const list = rows.value;
    const text = format.value === 'gero_json'
      ? geroJson(list, { vaultId: props.vaultId, network: props.network, exportedAt: at, tipHeight: props.tipHeight }, options.value)
      : format.value === 'koinly_csv'
        ? koinlyCsv(list, options.value, tokenName)
        : geroCsv(list, options.value);
    (props.save ?? downloadRecoveryFile)(new TextEncoder().encode(text), exportFileName(props.vaultId, format.value, at));
    emit('close');
  } catch {
    problem.value = t('gerovault.export.failed');
  } finally {
    busy.value = false;
  }
}

function close(): void {
  if (busy.value) return;
  emit('close');
}
</script>

<style scoped lang="scss">
.vault-export { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-export__text { margin: 0; color: var(--g-text-2); }
.vault-export__field { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-export__strong { color: var(--g-text-1); }
.vault-export__formats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-2); }
.vault-export__format { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: var(--g-s-3); border-radius: var(--g-r-control); border: 1px solid var(--g-hairline-2); background: transparent; text-align: left; cursor: pointer; }
.vault-export__format--on { border-color: var(--g-accent); }
.vault-export__options { display: flex; flex-direction: column; padding: var(--g-s-1) var(--g-s-4); }
/* Seen on preprod: the three options ran together. Each gets room and a hairline between. */
.vault-export__options > * { padding: var(--g-s-2) 0; }
.vault-export__options > * + * { border-top: 1px solid var(--g-hairline-1); }
.vault-export__opt { display: flex; flex-direction: column; gap: 2px; }
.vault-export__summary { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-4); }
.vault-export__stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-3); }
.vault-export__stat { display: flex; flex-direction: column; gap: 2px; }
.vault-export__foot { display: flex; justify-content: flex-end; gap: var(--g-s-3); flex-wrap: wrap; }
@media (max-width: 600px) {
  .vault-export__formats, .vault-export__stats { grid-template-columns: minmax(0, 1fr); }
}
</style>
