<template>
  <!-- Download tax CSV, as the Tax design canvas draws it: the format, what the file holds, its first line. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="0" :title="$t('tax.export.title')" :subtitle="subtitle" @close="emit('close')">
    <div class="tax-export" data-test="tax-export">
      <div class="tax-export__field">
        <span class="t-label">{{ $t('gerovault.export.format') }}</span>
        <div class="tax-export__formats" role="radiogroup" :aria-label="$t('gerovault.export.format')">
          <button
            v-for="f in FORMATS"
            :key="f"
            type="button"
            role="radio"
            :aria-checked="format === f"
            class="tax-export__format"
            :class="{ 'tax-export__format--on': format === f }"
            :data-test="`tax-export-format-${f}`"
            @click="format = f"
          >
            <span class="t-body tax-export__strong">{{ $t(`tax.export.${f}`) }}</span>
            <span class="g-mono tax-export__hint">{{ $t(f === 'koinly' ? `tax.${subject}.export.koinlyHint` : 'tax.export.nexusHint', { count: nexusHeader.length }) }}</span>
          </button>
        </div>
      </div>

      <dl class="glass-tier tax-export__summary" data-test="tax-export-summary">
        <div class="tax-export__row"><dt>{{ $t('tax.export.window') }}</dt><dd class="g-mono">{{ $t('tax.export.windowValue', days) }}</dd></div>
        <div class="tax-export__row"><dt>{{ $t('tax.export.valuesIn') }}</dt><dd class="g-mono">{{ $t('tax.export.valuesInValue', { currency: summary.currency }) }}</dd></div>
        <div class="tax-export__row"><dt>{{ $t('tax.export.rows') }}</dt><dd class="g-mono" data-test="tax-export-rows">{{ $t('tax.export.rowsValue', { rows: rowCount, events: eventCount }) }}</dd></div>
        <div class="tax-export__row"><dt>{{ $t('tax.coverage.noPrice') }}</dt><dd class="g-mono">{{ $t('tax.export.emptyCell', { n: summary.coverage.noPriceLegs }) }}</dd></div>
        <div class="tax-export__row"><dt>{{ $t('tax.coverage.unclassified') }}</dt><dd class="g-mono">{{ summary.coverage.unclassified }}</dd></div>
        <div v-if="subject === 'vault'" class="tax-export__row">
          <dt>{{ $t('gerovault.export.metadata') }}</dt>
          <dd>
            <v-switch v-model="includeMetadata" :disabled="!hasMetadata" color="primary" density="compact" hide-details inset :aria-label="$t('gerovault.export.metadata')" data-test="tax-export-metadata" />
          </dd>
        </div>
        <div v-else class="tax-export__row"><dt>{{ $t('tax.export.memos') }}</dt><dd class="g-mono">{{ $t('tax.export.memosNo') }}</dd></div>
      </dl>
      <p v-if="nexusHeader.includes('public_message')" class="t-caption tax-export__text">{{ $t('publicMessage.exports') }}</p>
      <p v-if="subject === 'vault'" class="t-caption tax-export__text" data-test="tax-export-metadata-about">
        {{ $t(hasMetadata ? 'tax.vault.export.metadata' : 'tax.vault.export.noMetadata', { vault: names[0] }) }}
      </p>

      <!-- Both first lines are laid out in one cell and only the chosen one shows, so switching
           formats never changes the dialog's height. -->
      <div v-if="detailsVisible" class="glass-tier tax-export__preview" data-test="tax-export-header">
        <span class="t-label">{{ $t('tax.export.firstLine') }}</span>
        <span class="tax-export__headers">
          <span v-for="f in FORMATS" :key="f" class="g-mono tax-export__hint" :class="{ 'tax-export__hidden': format !== f }" :aria-hidden="format !== f">{{ (f === 'nexus' ? nexusHeader : KOINLY_TAX_HEADER).join(', ') }}</span>
        </span>
      </div>

      <p class="t-caption tax-export__text">{{ $t('tax.export.about') }}</p>
      <!-- With several wallets, laid out for both formats and shown for Koinly, so the dialog keeps its height. -->
      <p v-if="names.length > 1" class="t-caption tax-export__text" :class="{ 'tax-export__hidden': format !== 'koinly' }" :aria-hidden="format !== 'koinly'" data-test="tax-export-one-vault">{{ $t(`tax.${subject}.export.koinlyOneVault`, { vault: names[0] }) }}</p>
      <GNote v-if="problem" tone="error" role="alert" data-test="tax-export-problem">{{ $t('tax.export.failed') }}</GNote>

      <div class="tax-export__foot">
        <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        <div class="tax-export__buttons">
          <GButton tier="secondary" @click="emit('close')">{{ $t('common.cancel') }}</GButton>
          <GButton tier="primary" data-test="tax-export-download" @click="download()">{{ $t('tax.export.download') }}</GButton>
        </div>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The tax CSV (`taxCsv.ts`), written on this device from every page already read: Nexus's own
 * columns, or Koinly's universal format. Vault metadata requires a fresh opt-in per download.
 */
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { downloadRecoveryFile } from '@/modules/gerovault/recovery/exportRecord';
import { KOINLY_TAX_HEADER, nexusTaxHeader, taxCsvFile, taxFileName, type TaxCsvFormat, type TaxMetadata } from './taxCsv';
import { windowDays } from './taxDisplay';
import type { TaxPage } from './taxPage';
import { allEvents, type TaxSummary } from './taxSummary';
import type { TaxSubject } from './taxWallets';

defineOptions({ name: 'TaxExportDialog' });

const props = defineProps<{
  isOpen: boolean;
  subject: TaxSubject;
  /** The id the file is named by: a vault's id, or the end of an account's stake address. */
  fileId: string;
  /** The wallets the read covers, this one first; already safe to show. */
  names: readonly string[];
  /** This wallet's stake address: Koinly's file is this wallet's alone. */
  wallet: string;
  /** The preset and year as the file name carries them ("GB 2025–26", "calendar 2025"). */
  label: string;
  /** The preset and year as people read them ("United Kingdom 2025–26"). */
  titleLabel: string;
  pages: readonly TaxPage[];
  summary: TaxSummary;
  metadata?: TaxMetadata;
  /** A test hands the file in here instead of downloading it. */
  save?: (bytes: Uint8Array, fileName: string) => void;
}>();
const emit = defineEmits<{ close: [] }>();

const FORMATS: readonly TaxCsvFormat[] = ['nexus', 'koinly'];
const { t } = useTranslation();
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('tax.export');
const format = ref<TaxCsvFormat>('nexus');
const problem = ref(false);

const events = computed(() => allEvents(props.pages));
const includeMetadata = ref(false);
const hasMetadata = computed(() => props.subject === 'vault' && props.metadata?.wallet === props.wallet
  && events.value.some(e => e.wallet === props.wallet && e.txHash && props.metadata?.byTx?.has(e.txHash.toLowerCase())));
const selectedMetadata = computed<TaxMetadata | undefined>(() => {
  if (!props.metadata || props.metadata.wallet !== props.wallet) return undefined;
  if (includeMetadata.value && hasMetadata.value) return props.metadata;
  return { wallet: props.wallet, publicMessages: props.metadata.publicMessages };
});
const nexusHeader = computed(() => nexusTaxHeader(events.value, selectedMetadata.value));
const file = computed(() => taxCsvFile(format.value, events.value, props.summary.currency, props.wallet, selectedMetadata.value));
const rowCount = computed(() => file.value.rowCount);
const eventCount = computed(() => (format.value === 'koinly' ? events.value.filter(e => e.wallet === props.wallet).length : events.value.length));
const days = computed(() => windowDays(props.summary.window));
const subtitle = computed(() => t('tax.export.subtitle', {
  vault: props.names.length > 1 ? t('tax.export.vaults', { first: props.names[0], n: props.names.length - 1 }) : props.names[0],
  label: props.titleLabel,
  n: props.summary.events,
}));

function download(): void {
  problem.value = false;
  try {
    const name = taxFileName(props.fileId, props.label, props.summary.window, format.value, props.names.length - 1, props.subject === 'vault' ? 'gerovault' : 'gero');
    (props.save ?? downloadRecoveryFile)(new TextEncoder().encode(file.value.text), name);
    emit('close');
  } catch {
    problem.value = true;
  }
}
</script>

<style scoped>
.tax-export { display: flex; flex-direction: column; gap: var(--g-s-4); }
.tax-export__text { margin: 0; color: var(--g-text-3); }
.tax-export__field { display: flex; flex-direction: column; gap: var(--g-s-2); }
.tax-export__strong { color: var(--g-text-1); }
.tax-export__formats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--g-s-2); }
.tax-export__format { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: var(--g-s-3) var(--g-s-4); border-radius: var(--g-r-control); border: 1px solid var(--g-hairline-2); background: transparent; text-align: left; cursor: pointer; min-width: 0; }
.tax-export__format--on { border-color: var(--g-accent); }
.tax-export__hint { color: var(--g-text-2); font-size: 12px; overflow-wrap: anywhere; }
.tax-export__summary { margin: 0; display: flex; flex-direction: column; padding: 0 var(--g-s-4); }
.tax-export__row { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); padding: var(--g-s-3) 0; }
.tax-export__row + .tax-export__row { border-top: 1px solid var(--g-hairline-1); }
.tax-export__row dt { color: var(--g-text-2); }
.tax-export__row dd { margin: 0; color: var(--g-text-1); text-align: right; }
.tax-export__preview { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.tax-export__headers { display: grid; }
.tax-export__headers > * { grid-area: 1 / 1; }
.tax-export__hidden { visibility: hidden; }
.tax-export__foot { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.tax-export__buttons { display: flex; gap: var(--g-s-2); }
@media (max-width: 600px) {
  .tax-export__formats { grid-template-columns: minmax(0, 1fr); }
}
</style>
