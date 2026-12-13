<template>
  <!-- Export ledger (GV-45), as the GeroVault design canvas's "Export ledger" (`Export`) draws it. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="0" :persistent="busy" :title="$t('gerovault.export.title')" :subtitle="subtitle" @close="close()">
    <div class="vault-export" data-test="vault-export">
      <div class="vault-export__notax">
        <span class="vault-export__pill">{{ $t('gerovault.export.noTax') }}</span>
        <InfoTooltip :label="$t('gerovault.export.noTax')" :text="$t('gerovault.export.noTaxAbout')" />
      </div>

      <div class="vault-export__field">
        <span class="t-label">{{ $t('gerovault.export.format') }}</span>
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
            <span class="g-mono vault-export__hint">{{ $t(f.hint) }}</span>
          </button>
        </div>
      </div>

      <div class="glass-tier vault-export__options">
        <div class="vault-export__option">
          <span class="vault-export__option-label">
            {{ $t('gerovault.export.metadata') }}
            <InfoTooltip :label="$t('gerovault.export.metadata')" :text="$t('gerovault.export.memosAbout')" />
          </span>
          <v-switch v-model="memos" color="primary" density="compact" hide-details inset :aria-label="$t('gerovault.export.metadata')" data-test="vault-export-memos" />
        </div>
        <div class="vault-export__option">
          <span class="vault-export__option-label">
            {{ $t('gerovault.export.approvers') }}
            <InfoTooltip :label="$t('gerovault.export.approvers')" :text="$t('gerovault.export.approversAbout')" />
          </span>
          <v-switch v-model="approvers" color="primary" density="compact" hide-details inset :disabled="format === 'koinly_csv'" :aria-label="$t('gerovault.export.approvers')" data-test="vault-export-approvers" />
        </div>
        <div class="vault-export__option">
          <span class="vault-export__option-label">
            {{ $t('gerovault.export.dailyClose') }}
            <InfoTooltip :label="$t('gerovault.export.dailyClose')" :text="$t('gerovault.export.dailyCloseAbout')" />
          </span>
          <v-switch :model-value="false" color="primary" density="compact" hide-details inset disabled :aria-label="$t('gerovault.export.dailyClose')" data-test="vault-export-daily-close" />
        </div>
        <div class="vault-export__option">
          <span class="vault-export__option-label">
            {{ $t('gerovault.export.legacy') }}
            <InfoTooltip :label="$t('gerovault.export.legacy')" :text="$t('gerovault.export.legacyAbout')" />
          </span>
          <v-switch :model-value="false" color="primary" density="compact" hide-details inset disabled :aria-label="$t('gerovault.export.legacy')" data-test="vault-export-legacy" />
        </div>
      </div>

      <span v-if="rows.some(r => r.publicMessage?.length)" class="t-caption vault-export__text">{{ $t('publicMessage.exports') }}</span>
      <!-- What the file holds, before it is written. -->
      <dl class="glass-tier vault-export__summary" data-test="vault-export-summary">
        <div class="vault-export__row"><dt>{{ $t('gerovault.export.stat.reconciled') }}</dt><dd class="g-mono" data-test="vault-export-reconciled">{{ $t('gerovault.export.stat.ofTotal', { n: summary.reconciled, total: summary.total }) }}</dd></div>
        <div class="vault-export__row"><dt>{{ $t('gerovault.export.stat.providerOnly') }}</dt><dd class="g-mono" data-test="vault-export-provider-only">{{ $t('gerovault.export.stat.marked', { n: summary.providerOnly }) }}</dd></div>
        <div class="vault-export__row"><dt>{{ $t('gerovault.export.stat.notSettled') }}</dt><dd class="g-mono" data-test="vault-export-not-settled">{{ $t('gerovault.export.stat.marked', { n: summary.notSettled }) }}</dd></div>
        <div class="vault-export__row"><dt>{{ $t('gerovault.export.stat.unpriced') }}</dt><dd class="g-mono" data-test="vault-export-unpriced">{{ $t('gerovault.export.stat.emptyFiat', { assets: unpricedNames }) }}</dd></div>
        <div class="vault-export__row"><dt>{{ $t('gerovault.export.stat.rolledBack') }}</dt><dd class="g-mono" data-test="vault-export-rolled-back">{{ $t('gerovault.export.stat.rolledBackValue', { n: summary.rolledBack }) }}</dd></div>
      </dl>
      <span v-if="more" class="t-caption vault-export__text" data-test="vault-export-more">{{ $t('gerovault.export.more') }}</span>

      <!-- Details: the header of the file the chosen format writes. -->
      <div v-if="detailsVisible" class="glass-tier vault-export__preview" data-test="vault-export-header-preview">
        <span class="t-label">{{ $t('gerovault.export.headerPreview') }}</span>
        <span class="g-mono vault-export__hint">{{ headerPreview }}</span>
      </div>

      <GNote v-if="problem" tone="error" role="alert" data-test="vault-export-problem">{{ problem }}</GNote>

      <div class="vault-export__foot">
        <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        <GButton tier="primary" :loading="busy" data-test="vault-export-download" @click="download()">{{ $t('gerovault.export.open') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The ledger export (GV-45): the rows History shows, read on this device (`ledgerExport.ts`). Before
 * the file is written, every page of the vault's history is read (`loadAll`), so the file is never
 * a part of the ledger. Memos and who approved stay on this device unless the owner turns them on.
 * CoinTracker and the scheduled monthly close are phase 2 (#1755). The daily-close column waits for
 * GV-11's price snapshots, and legacy address rows for a migrated vault's timeline (GV-32).
 */
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { downloadRecoveryFile } from '@/modules/gerovault/recovery/exportRecord';
import { tokenName } from '@/modules/gerovault/spend/display';
import type { HistoryProposal } from './historyDisplay';
import type { LedgerEntry } from './ledger';
import type { MetadataNote } from './transactionMetadata';
import {
  geroCsvHeader,
  KOINLY_HEADER,
  exportFileName,
  exportRows,
  exportSummary,
  geroCsv,
  geroJson,
  koinlyCsv,
  unpricedTokens,
  type ExportFormat,
  type ExportOptions,
} from './ledgerExport';

defineOptions({ name: 'VaultExportDialog' });

const props = defineProps<{
  isOpen: boolean;
  vaultId: string;
  /** The vault's name on this device, raw: shown through `displayLabel`. */
  vaultName?: string;
  network: string;
  history: readonly VaultHistoryEntry[];
  entries: ReadonlyMap<string, LedgerEntry>;
  proposals: ReadonlyMap<string, HistoryProposal>;
  /** The owners' notes by transaction id (GV-114). */
  notes?: ReadonlyMap<string, readonly MetadataNote[]>;
  /** More history pages to read. */
  more: boolean;
  /** Reads every remaining page and waits for this device to read their transactions. */
  loadAll: () => Promise<void>;
  ownerName: (credential: string) => string;
  /** The vault's participants' payment and stake key hashes: who an on-chain witness belongs to. */
  participants?: readonly { readonly credential: string; readonly stakeKeyHash: string }[];
  tipHeight: number | null;
  /** A test hands the file in here instead of downloading it. */
  save?: (bytes: Uint8Array, fileName: string) => void;
  now?: () => number;
}>();
const emit = defineEmits<{ close: [] }>();

const FORMATS: readonly { id: ExportFormat; title: string; hint: string }[] = [
  { id: 'gero_json', title: 'gerovault.export.geroJson', hint: 'gerovault.export.geroJsonHint' },
  { id: 'gero_csv', title: 'gerovault.export.geroCsv', hint: 'gerovault.export.geroCsvHint' },
  { id: 'koinly_csv', title: 'gerovault.export.koinly', hint: 'gerovault.export.koinlyHint' },
];

const { t } = useTranslation();
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.export');
const format = ref<ExportFormat>('gero_json');
const memos = ref(false);
const approvers = ref(false);
const busy = ref(false);
const problem = ref<string | null>(null);

const options = computed<ExportOptions>(() => ({ memos: memos.value, approvers: approvers.value && format.value !== 'koinly_csv' }));
/** A signing key hash to the participant it belongs to (its payment or its stake vault key). */
const participantOf = computed(() => {
  const byKey = new Map<string, string>();
  for (const p of props.participants ?? []) {
    byKey.set(p.credential, p.credential);
    byKey.set(p.stakeKeyHash, p.credential);
  }
  return (keyHash: string) => byKey.get(keyHash);
});
const rows = computed(() => exportRows(props.history, props.entries, props.proposals, props.tipHeight, options.value, props.ownerName, participantOf.value, props.notes ?? new Map()));
const summary = computed(() => exportSummary(rows.value));
const subtitle = computed(() => t('gerovault.export.subtitle', {
  vault: props.vaultName ? displayLabel(props.vaultName) : t('gerovault.vault.title'),
  n: summary.value.total,
}));
/** ADA has no snapshot price either: every value cell is empty, so ADA leads the list. */
const unpricedNames = computed(() => ['ADA', ...unpricedTokens(rows.value).map(tk => tokenName(tk) || `${tk.policyId.slice(0, 8)}…`)].join(', '));
const headerPreview = computed(() => {
  if (format.value === 'gero_csv') return geroCsvHeader(rows.value, options.value).join(', ');
  if (format.value === 'koinly_csv') return KOINLY_HEADER.join(', ');
  return 'format, vaultId, network, exportedAt, tipHeight, settledDepth, finalDepth, options, summary, rows[]';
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
        : geroCsv(list, props.vaultId, options.value);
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
.vault-export__notax { display: flex; align-items: center; gap: var(--g-s-2); }
.vault-export__pill { display: inline-flex; align-items: center; height: 26px; padding: 0 var(--g-s-3); border-radius: var(--g-r-chip); border: 1px solid var(--g-hairline-2); color: var(--g-text-2); font-size: 13px; }
.vault-export__field { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-export__strong { color: var(--g-text-1); }
.vault-export__formats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--g-s-2); }
.vault-export__format { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: var(--g-s-3) var(--g-s-4); border-radius: var(--g-r-control); border: 1px solid var(--g-hairline-2); background: transparent; text-align: left; cursor: pointer; min-width: 0; }
.vault-export__format--on { border-color: var(--g-accent); }
.vault-export__hint { color: var(--g-text-2); font-size: 12px; overflow-wrap: anywhere; }
.vault-export__options { display: flex; flex-direction: column; padding: var(--g-s-1) var(--g-s-4); }
.vault-export__option { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); min-height: 48px; }
.vault-export__option + .vault-export__option { border-top: 1px solid var(--g-hairline-1); }
.vault-export__option-label { display: inline-flex; align-items: center; gap: var(--g-s-1); color: var(--g-text-1); }
.vault-export__option :deep(.v-switch) { flex: none; }
.vault-export__summary { margin: 0; display: flex; flex-direction: column; padding: 0 var(--g-s-4); }
.vault-export__row { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); padding: var(--g-s-3) 0; }
.vault-export__row + .vault-export__row { border-top: 1px solid var(--g-hairline-1); }
.vault-export__row dt { color: var(--g-text-2); }
.vault-export__row dd { margin: 0; color: var(--g-text-1); text-align: right; }
.vault-export__preview { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.vault-export__foot { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
@media (max-width: 600px) {
  .vault-export__formats { grid-template-columns: minmax(0, 1fr); }
}
</style>
