<template>
  <!-- The vault's activity log (GV-113): who proposed, signed, rejected, cancelled and submitted each
       request, from which device, and whether this device holds the signed frame that proves it. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="0" :persistent="busy" :title="$t('gerovault.activity.title')" @close="close()">
    <div class="vault-activity" data-test="vault-activity">
      <p class="t-body-sm vault-activity__lead">{{ $t('gerovault.activity.lead') }}</p>

      <EmptyState v-if="state === 'loading'" icon="mdi-timeline-text-outline" :message="$t('common.loading')" />
      <ErrorState v-else-if="state === 'failed'" :message="$t('gerovault.activity.loadFailed')" retryable @retry="load()" />
      <EmptyState v-else-if="groups.length === 0" icon="mdi-timeline-text-outline" :message="$t('gerovault.activity.empty')" />

      <div v-else class="vault-activity__list">
        <section v-for="group in groups" :key="group.proposalId" class="glass-tier vault-activity__request" :data-test="`vault-activity-request-${group.proposalId}`">
          <header class="vault-activity__head">
            <span class="t-body vault-activity__title">{{ group.title }}</span>
            <span v-if="group.txId" class="t-caption g-mono vault-activity__tx">{{ shortTxId(group.txId) }}</span>
          </header>
          <ul class="vault-activity__acts">
            <li v-for="(entry, i) in group.entries" :key="i" class="vault-activity__act" data-test="vault-activity-act">
              <v-icon :icon="PROOF_ICONS[entry.proof]" size="16" :class="`vault-activity__proof--${entry.proof}`" :aria-label="$t(`gerovault.activity.proof.${entry.proof}`)" />
              <span class="t-body-sm vault-activity__what">
                {{ $t(`gerovault.activity.kind.${entry.kind}`, { name: actorName(entry) }) }}
                <small class="vault-activity__meta" data-test="vault-activity-meta">{{ metaText(entry) }}</small>
              </span>
            </li>
          </ul>
        </section>
      </div>

      <div class="glass-tier vault-activity__export">
        <div class="vault-activity__option">
          <span>{{ $t('gerovault.export.memos') }}</span>
          <v-switch v-model="memos" color="primary" density="compact" hide-details inset :aria-label="$t('gerovault.export.memos')" data-test="vault-activity-memos" />
        </div>
        <p class="t-caption vault-activity__hint">{{ $t('gerovault.activity.exportAbout') }}</p>
      </div>

      <GNote v-if="problem" tone="error" role="alert" data-test="vault-activity-problem">{{ problem }}</GNote>

      <div class="vault-activity__foot">
        <GButton tier="secondary" :disabled="busy" @click="close()">{{ $t('common.close') }}</GButton>
        <GButton tier="primary" :loading="busy" :disabled="state !== 'ready' || groups.length === 0" data-test="vault-activity-export" @click="exportLog()">
          {{ $t('gerovault.activity.export') }}
        </GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * The activity log of a vault (GV-113, no hash chain): read from the worker, which keeps the signed
 * frame of every act it accepted or sent and checks it against the manifest each time. Times are this
 * device's; a frame carries none of its sender's. The export is a file an auditor verifies offline
 * (`verifyActivityExport`), memos only when asked.
 */
import { computed, ref, shallowRef, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { useProposalClient, type ActivityEntryView } from '@/modules/gerovault/proposals/proposalClient';
import { shortTxId } from '@/modules/gerovault/proposals/proposalDisplay';
import { saveTextFile } from '@/modules/gerovault/spend/files';

defineOptions({ name: 'VaultActivityDialog' });

const props = defineProps<{
  isOpen: boolean;
  walletId: number;
  vaultId: string;
  /** An owner's name on this device (already safe to show). */
  ownerName: (credential: string) => string;
  /** A test hands the file in here instead of downloading it. */
  save?: (fileName: string, text: string) => void;
  now?: () => number;
}>();
const emit = defineEmits<{ close: [] }>();

const { t } = useTranslation();
const client = useProposalClient();

const PROOF_ICONS: Readonly<Record<ActivityEntryView['proof'], string>> = {
  signed: 'mdi-check-decagram-outline',
  file: 'mdi-file-sign',
  none: 'mdi-minus-circle-outline',
  removed_device: 'mdi-cellphone-remove',
  invalid: 'mdi-alert-outline',
};

const state = ref<'loading' | 'ready' | 'failed'>('loading');
const entries = shallowRef<readonly ActivityEntryView[]>([]);
const memos = ref(false);
const busy = ref(false);
const problem = ref<string | null>(null);

const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The acts by request, in the order the worker gave them (newest request first). */
const groups = computed(() => {
  const byId = new Map<string, { proposalId: string; txId?: string; title: string; entries: ActivityEntryView[] }>();
  for (const entry of entries.value) {
    const group = byId.get(entry.proposalId) ?? { proposalId: entry.proposalId, ...(entry.txId ? { txId: entry.txId } : {}), title: entry.memo ? displayLabel(entry.memo) : t('gerovault.activity.untitled'), entries: [] };
    group.entries.push(entry);
    byId.set(entry.proposalId, group);
  }
  return [...byId.values()];
});

function actorName(entry: ActivityEntryView): string {
  if (entry.proposerLabel !== undefined) return t('gerovault.proposals.row.proposer', { name: displayLabel(entry.proposerLabel) });
  if (entry.credential) return props.ownerName(entry.credential);
  return t('gerovault.activity.someone');
}

/** The device (its label in the manifest, a claim), how it came, and when this device saw it. */
function metaText(entry: ActivityEntryView): string {
  const device = entry.via === 'file'
    ? t('gerovault.activity.byFile')
    : !entry.device
      ? t('gerovault.activity.unknownDevice')
      : entry.device.removed
        ? t('gerovault.activity.removedDevice')
        : entry.device.label ? displayLabel(entry.device.label) : t('gerovault.activity.unnamedDevice');
  return [device, t('gerovault.activity.seenAt', { time: formatter.format(new Date(entry.at)) }), t(`gerovault.activity.proof.${entry.proof}`)].join(' · ');
}

let generation = 0;
async function load(): Promise<void> {
  const mine = ++generation;
  state.value = 'loading';
  try {
    const result = await client.activity(props.walletId, props.vaultId);
    if (mine !== generation) return;
    entries.value = result.entries;
    state.value = 'ready';
  } catch {
    if (mine === generation) state.value = 'failed';
  }
}

watch(() => props.isOpen, open => {
  if (!open) return;
  problem.value = null;
  void load();
}, { immediate: true });

async function exportLog(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    const { text } = await client.exportActivity(props.walletId, props.vaultId, memos.value);
    const day = new Date((props.now ?? Date.now)()).toISOString().slice(0, 10);
    const fileName = `gerovault-${props.vaultId.slice(0, 8)}-activity-${day}.json`;
    (props.save ?? saveTextFile)(fileName, text);
  } catch {
    problem.value = t('gerovault.activity.exportFailed');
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
.vault-activity { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-activity__lead { margin: 0; color: var(--g-text-2); }
.vault-activity__list { display: flex; flex-direction: column; gap: var(--g-s-3); max-height: 50vh; overflow-y: auto; }
.vault-activity__request { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.vault-activity__head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--g-s-3); }
.vault-activity__title { color: var(--g-text-1); overflow-wrap: anywhere; }
.vault-activity__tx { color: var(--g-text-3); }
.vault-activity__acts { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-activity__act { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: var(--g-s-2); align-items: start; }
.vault-activity__what { display: flex; flex-direction: column; gap: 2px; color: var(--g-text-1); }
.vault-activity__meta { color: var(--g-text-3); font-size: 12px; }
.vault-activity__proof--signed { color: var(--g-success); }
.vault-activity__proof--invalid { color: var(--g-error); }
.vault-activity__proof--file,
.vault-activity__proof--none,
.vault-activity__proof--removed_device { color: var(--g-text-3); }
.vault-activity__export { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.vault-activity__option { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); color: var(--g-text-2); font-size: 13px; }
.vault-activity__hint { margin: 0; color: var(--g-text-3); }
.vault-activity__foot { display: flex; justify-content: flex-end; gap: var(--g-s-3); flex-wrap: wrap; }
</style>
