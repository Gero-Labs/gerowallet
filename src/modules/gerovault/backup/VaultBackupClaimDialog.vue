<template>
  <!-- A backup holder's claim after the date (GV-71, the design canvas's "Backup holder: claim after
       the date"): from the vault's scripts and the chain only, through an independent provider. -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="claim.phase.value === 'signing' || claim.phase.value === 'submitting'"
    :title="$t('gerovault.claim.title', { name: vaultName })"
    :subtitle="$t('gerovault.claim.subtitle')"
    @close="emit('close')"
  >
    <div class="backup-claim" data-test="backup-claim">
      <p class="t-body-sm backup-claim__muted">{{ $t('gerovault.claim.lead', { threshold: backupThreshold, holders: holderCount }) }}</p>

      <!-- What this device checked: the vault's own scripts, this wallet's backup key, and no Gero service. -->
      <ul class="glass-tier backup-claim__checks" data-test="backup-claim-checks">
        <li><v-icon size="16" color="var(--g-accent)" aria-hidden="true">mdi-check</v-icon><span class="t-body-sm">{{ $t('gerovault.claim.checkScripts') }}</span></li>
        <li><v-icon size="16" color="var(--g-accent)" aria-hidden="true">mdi-check</v-icon><span class="t-body-sm">{{ $t('gerovault.claim.checkKey', { name: selfName }) }}</span></li>
        <li><v-icon size="16" color="var(--g-text-2)" aria-hidden="true">mdi-information-outline</v-icon><span class="t-body-sm backup-claim__muted">{{ $t('gerovault.claim.checkProvider', { provider: reader.provider }) }}</span></li>
      </ul>

      <div v-if="claim.phase.value === 'loading' || claim.phase.value === 'planning'" class="g-skeleton backup-claim__skeleton" role="status" :aria-label="$t('common.loading')"></div>

      <GNote v-else-if="claim.phase.value === 'before'" icon="mdi-clock-outline" role="status" data-test="backup-claim-before">
        {{ $t('gerovault.claim.before', { date: opensText }) }}
      </GNote>

      <template v-else-if="claim.holdings.value">
        <dl class="glass-tier backup-claim__rows" data-test="backup-claim-holdings">
          <div><dt class="t-body-sm">{{ $t('gerovault.claim.holds') }}</dt><dd class="t-body-sm g-num">{{ holdsText }}</dd></div>
          <div><dt class="t-body-sm">{{ $t('gerovault.claim.rewards') }}</dt><dd class="t-body-sm g-num">{{ adaText(claim.holdings.value.stake.rewardsLovelace) }}</dd></div>
          <div v-if="claim.holdings.value.stake.registered"><dt class="t-body-sm">{{ $t('gerovault.claim.deposit') }}</dt><dd class="t-body-sm g-num">{{ adaText(claim.holdings.value.stake.depositLovelace) }}</dd></div>
        </dl>

        <v-text-field
          v-model="claim.destination.value"
          :label="$t('gerovault.claim.destination')"
          :hint="$t('gerovault.claim.destinationHint')"
          persistent-hint
          density="compact"
          variant="outlined"
          spellcheck="false"
          autocomplete="off"
          class="g-mono"
          :readonly="claim.phase.value !== 'ready'"
          :error-messages="claim.error.value?.code === 'destination' ? [$t('gerovault.claim.error.destination')] : []"
          data-test="backup-claim-destination"
        />

        <template v-if="claim.batches.value.length > 0">
          <dl class="glass-tier backup-claim__rows" data-test="backup-claim-receipt">
            <div><dt class="t-body-sm">{{ $t('gerovault.claim.transactions', { n: claim.batches.value.length }) }}<small class="t-caption backup-claim__muted">{{ $t(endsStaking ? 'gerovault.claim.stakingLast' : 'gerovault.claim.noStaking') }}</small></dt><dd class="t-body-sm g-num">{{ adaText(totalOut) }}</dd></div>
            <div><dt class="t-body-sm">{{ $t('gerovault.claim.fees') }}</dt><dd class="t-body-sm g-num">{{ adaText(totalFee) }}</dd></div>
            <div><dt class="t-body-sm">{{ $t('gerovault.claim.validFrom') }}<small class="t-caption backup-claim__muted">{{ $t('gerovault.claim.validFromHint') }}</small></dt><dd class="t-body-sm g-mono">{{ $t('gerovault.claim.slot', { slot: validFrom }) }}</dd></div>
          </dl>

          <div class="backup-claim__signers" data-test="backup-claim-signers">
            <span class="t-body-sm">{{ $t('gerovault.claim.signatures', { collected: collected, threshold: backupThreshold }) }}</span>
            <div v-for="(b, i) in claim.batches.value" :key="b.bundle.txId" class="backup-claim__batch">
              <span class="t-caption g-mono">{{ $t('gerovault.claim.batch', { k: i + 1, n: claim.batches.value.length }) }} · {{ b.bundle.txId.slice(0, 12) }}…</span>
              <span class="t-caption">{{ $t('gerovault.claim.batchSigned', { collected: claim.progress.value[i]?.collected ?? 0, threshold: backupThreshold }) }}</span>
              <GButton v-if="backupThreshold > 1" compact tier="tertiary" data-test="backup-claim-export" @click="exportBundle(i)">{{ $t('gerovault.claim.export') }}</GButton>
            </div>
            <label v-if="backupThreshold > 1" class="backup-claim__import">
              <span class="t-body-sm">{{ $t('gerovault.claim.import') }}</span>
              <input type="file" accept=".json,application/json" multiple data-test="backup-claim-import" @change="importFiles($event)">
            </label>
          </div>
        </template>

        <GNote v-if="claim.submitted.value.length > 0" icon="mdi-check-circle-outline" role="status" data-test="backup-claim-sent">
          {{ $t('gerovault.claim.sent', { k: claim.submitted.value.length, n: claim.batches.value.length }) }}
        </GNote>
      </template>

      <GNote v-if="errorText" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="backup-claim-error">{{ errorText }}</GNote>

      <VaultSignPanel
        v-if="claim.phase.value === 'planned' && !claim.signedHere.value"
        :support="support"
        @sign="(password: string, bytes?: Uint8Array) => claim.signHere(password, bytes)"
      />
      <div v-else-if="claim.phase.value === 'signing' || claim.phase.value === 'submitting'" class="g-skeleton backup-claim__skeleton" role="status" :aria-label="$t('common.loading')"></div>

      <div class="backup-claim__actions">
        <GButton tier="secondary" @click="emit('close')">{{ $t('common.close') }}</GButton>
        <GButton v-if="claim.phase.value === 'ready'" tier="primary" data-test="backup-claim-prepare" @click="claim.prepare()">{{ $t('gerovault.claim.prepare') }}</GButton>
        <GButton
          v-else-if="(claim.phase.value === 'planned' || claim.phase.value === 'error') && claim.complete.value"
          tier="primary"
          data-test="backup-claim-submit"
          @click="claim.submitAll()"
        >{{ $t('gerovault.claim.submit', { n: claim.batches.value.length - claim.submitted.value.length }) }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The claim dialog over `useBackupClaim`. It is opened from the vault's Owners and policy tab by a
 * wallet that holds one of the vault's backup keys (a restored candidate too). Before the date it
 * shows the date and offers nothing to sign.
 */
import { computed, onMounted } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { backupPathOpensAtMs, displayLabel } from '@/shared/gerovault';
import { walletStore } from '@/stores/walletStore';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { adaText } from '@/modules/gerovault/spend/display';
import { saveTextFile, readTextFile } from '@/modules/gerovault/spend/files';
import { requestVaultWitnessFile } from '@/modules/gerovault/spend/signClient';
import { signerSupport } from '@/modules/gerovault/spend/signer';
import { MAX_WITNESS_FILE_BYTES } from '@/modules/gerovault/spend/constants';
import { createKoiosChainReader, type IndependentChainReader } from '@/modules/gerovault/chain/koiosChainReader';
import { useBackupClaim, type ClaimDeps } from './useBackupClaim';

defineOptions({ name: 'VaultBackupClaimDialog' });

const props = defineProps<{
  isOpen: boolean;
  record: VaultRecord;
  walletId: number;
  /** A test passes its own; otherwise the public Koios API of the vault's network. */
  reader?: IndependentChainReader;
  sign?: ClaimDeps['sign'];
  /** Where the claim goes unless the user types another; default this wallet's own address. */
  ownAddress?: string;
  now?: () => number;
}>();
const emit = defineEmits<{ close: [] }>();

const { t } = useTranslation();
const reader = props.reader ?? createKoiosChainReader(props.record.network);
const wallet = walletStore.loggedWallet as (Parameters<typeof signerSupport>[0] & { baseAddress?: string }) | null | undefined;
const claim = useBackupClaim({
  record: props.record,
  walletId: props.walletId,
  reader,
  sign: props.sign ?? (input => requestVaultWitnessFile(input)),
  ownAddress: props.ownAddress ?? (typeof wallet?.baseAddress === 'string' ? wallet.baseAddress : ''),
  ...(props.now ? { now: props.now } : {}),
});
onMounted(() => { void claim.load(); });

const support = computed(() => signerSupport(wallet ?? null));
const vaultName = computed(() => (props.record.name ? displayLabel(props.record.name) : t('gerovault.vault.title')));
const backupThreshold = computed(() => claim.context.value?.threshold ?? 0);
const holderCount = computed(() => claim.context.value?.owners.length ?? 0);
const selfName = computed(() => {
  const self = claim.context.value?.self;
  return self?.label ? displayLabel(self.label) : t('gerovault.claim.you');
});
const opensText = computed(() => {
  const slot = claim.context.value?.backupAfterSlot;
  const ms = slot !== undefined ? backupPathOpensAtMs(props.record.network, slot) : undefined;
  return ms !== undefined ? new Date(ms).toLocaleString() : '';
});
const holdsText = computed(() => {
  const h = claim.holdings.value;
  if (!h) return '';
  return h.tokens > 0 ? t('gerovault.claim.holdsValue', { ada: adaText(h.lovelace), tokens: h.tokens }) : adaText(h.lovelace);
});
const endsStaking = computed(() => claim.batches.value.some(b => b.endsStaking));
const totalOut = computed(() => claim.batches.value.reduce((sum, b) => sum + b.built.output.lovelace, 0n));
const totalFee = computed(() => claim.batches.value.reduce((sum, b) => sum + b.built.fee, 0n));
const validFrom = computed(() => (claim.validFrom.value === null ? '' : claim.validFrom.value.toLocaleString('en-US')));
const collected = computed(() => Math.min(...claim.progress.value.map(p => p.collected), backupThreshold.value));

const ERROR_KEYS: Readonly<Record<string, string>> = {
  unreadable: 'gerovault.claim.error.unreadable',
  not_backup_holder: 'gerovault.claim.error.notHolder',
  before_date: 'gerovault.claim.error.beforeDate',
  refused: 'gerovault.claim.error.refused',
  sign_failed: 'gerovault.claim.error.sign',
  witness: 'gerovault.claim.error.witness',
  submit: 'gerovault.claim.error.submit',
  nothing: 'gerovault.claim.error.nothing',
  funds: 'gerovault.claim.error.funds',
  fee: 'gerovault.claim.error.fee',
  build: 'gerovault.claim.error.build',
};
const errorText = computed(() => {
  const e = claim.error.value;
  if (!e || e.code === 'destination') return '';
  return t(ERROR_KEYS[e.code] ?? 'gerovault.claim.error.build');
});

function exportBundle(i: number): void {
  const file = claim.exportBundle(i);
  if (file) saveTextFile(file.name, file.text);
}

async function importFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  for (const file of Array.from(input.files ?? [])) {
    const text = await readTextFile(file, MAX_WITNESS_FILE_BYTES);
    if (text !== null) await claim.importWitness(text);
  }
  input.value = '';
}
</script>

<style scoped>
.backup-claim {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.backup-claim__muted {
  margin: 0;
  color: var(--g-text-2);
}
.backup-claim__checks {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: var(--g-s-3) var(--g-s-4);
  list-style: none;
  border-radius: var(--g-r-card);
}
.backup-claim__checks li {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
}
.backup-claim__rows {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
}
.backup-claim__rows > div {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.backup-claim__rows dt {
  display: flex;
  flex-direction: column;
}
.backup-claim__rows dd {
  margin: 0;
}
.backup-claim__signers {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.backup-claim__batch {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.backup-claim__import {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}
.backup-claim__skeleton {
  height: 72px;
  border-radius: var(--g-r-card);
}
.backup-claim__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--g-s-2);
}
</style>
