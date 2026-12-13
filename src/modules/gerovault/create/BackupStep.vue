<template>
  <!-- The dated backup path (GV-69): who holds the backup keys, how many of them it takes, and from
       when. The date is a fixed slot in the script: it can't be moved or cancelled. -->
  <div class="backup-step" data-test="create-backup">
    <section class="glass-panel gvc-card" :aria-labelledby="ids.holders">
      <h2 :id="ids.holders" class="t-heading gvc-card__title">{{ $t('gerovault.create.backup.holdersTitle') }}</h2>
      <p class="t-body-sm gvc-muted backup-step__intro">{{ $t('gerovault.create.backup.holdersIntro') }}</p>
    </section>

    <CosignerCard
      v-for="(draft, i) in flow.holderDrafts.value"
      :key="draft.id"
      :flow="flow"
      :draft="draft"
      :reading="flow.holderReadings.value[i]"
      :position="i + 1"
      :details="details"
      role="backup"
      :removable="flow.holderDrafts.value.length > 1"
      @remove="flow.removeHolder(draft.id)"
    />

    <section class="glass-panel gvc-card" :aria-labelledby="ids.terms">
      <div class="gvc-card__head">
        <h2 :id="ids.terms" class="t-heading gvc-card__title">{{ $t('gerovault.create.backup.termsTitle') }}</h2>
        <GButton compact tier="secondary" :disabled="flow.holderDrafts.value.length >= MAX_BACKUP_KEYS" data-test="create-backup-add" @click="flow.addHolder()">
          <v-icon size="small" start aria-hidden="true">mdi-account-plus-outline</v-icon>{{ $t('gerovault.create.backup.add') }}
        </GButton>
      </div>
      <CountStepper
        :label="$t('gerovault.create.backup.threshold')"
        :info="$t('gerovault.create.backup.thresholdInfo')"
        :value="flow.backup.threshold"
        :min="1"
        :max="flow.holderDrafts.value.length"
        :display="`${flow.backup.threshold} / ${flow.holderDrafts.value.length}`"
        :decrease-label="$t('gerovault.create.backup.lowerThreshold')"
        :increase-label="$t('gerovault.create.backup.raiseThreshold')"
        data-test="create-backup-threshold"
        @update="flow.setBackupThreshold"
      />

      <div class="backup-step__when">
        <v-text-field
          :model-value="flow.backup.date"
          type="date"
          :label="$t('gerovault.create.backup.date')"
          density="compact"
          variant="outlined"
          hide-details
          data-test="create-backup-date"
          @update:model-value="flow.setBackupTime({ date: $event })"
        />
        <v-text-field
          :model-value="flow.backup.time"
          type="time"
          :label="$t('gerovault.create.backup.time', { zone: timeZone })"
          density="compact"
          variant="outlined"
          hide-details
          data-test="create-backup-time"
          @update:model-value="flow.setBackupTime({ time: $event })"
        />
      </div>
      <p class="t-caption gvc-faint" data-test="create-backup-earliest">{{ $t('gerovault.create.backup.dateHint', { earliest: formatDay(earliestMs) }) }}</p>
      <p v-if="problem" class="t-caption gvc-error" role="alert" data-test="create-backup-problem">
        {{ $t(BACKUP_PROBLEM_KEYS[problem.code], { earliest: problem.earliestMs !== undefined ? formatDay(problem.earliestMs) : '' }) }}
      </p>
      <p v-else-if="terms" class="t-body-sm" data-test="create-backup-opens">
        {{ $t('gerovault.create.backup.opens', { threshold: terms.threshold, holders: flow.holderDrafts.value.length, date: formatMoment(terms.opensAtMs) }) }}
      </p>
      <dl v-if="details && terms" class="gvc-facts t-caption" data-test="create-backup-details">
        <dt>{{ $t('gerovault.create.backup.slot') }}</dt>
        <dd class="g-mono">{{ terms.afterSlot.toLocaleString('en-US') }}</dd>
      </dl>
    </section>

    <GNote v-if="flow.holderOwnerNames.value.length > 0" icon="mdi-alert-outline" role="status" data-test="create-backup-owner">
      {{ $t('gerovault.create.backup.alsoOwner', { names: flow.holderOwnerNames.value.map(displayLabel).join(', ') }) }}
    </GNote>

    <section class="glass-panel gvc-card" :aria-labelledby="ids.know" data-test="create-backup-rules">
      <h2 :id="ids.know" class="t-heading gvc-card__title">{{ $t('gerovault.create.backup.knowTitle') }}</h2>
      <ul class="t-body-sm backup-step__rules">
        <li>{{ $t('gerovault.create.backup.ruleFixed') }}</li>
        <li>{{ $t('gerovault.create.backup.ruleStake') }}</li>
        <li>{{ $t('gerovault.create.backup.ruleTheft', { threshold: flow.template.threshold }) }}</li>
        <li>{{ $t('gerovault.create.backup.ruleLostKey') }}</li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { BACKUP_MIN_DELAY_MS, MAX_BACKUP_KEYS, displayLabel } from '@/shared/gerovault';
import CosignerCard from './CosignerCard.vue';
import CountStepper from './CountStepper.vue';
import { BACKUP_PROBLEM_KEYS } from './messages';
import type { BackupProblem } from './createVault';
import type { CreateVaultFlow } from './useCreateVault';

const props = defineProps<{ flow: CreateVaultFlow; details: boolean; now?: () => number }>();

const check = computed(() => props.flow.backupCheck.value);
const terms = computed(() => ('problem' in check.value ? undefined : check.value));
const problem = computed<{ code: BackupProblem; earliestMs?: number } | undefined>(() => {
  const c = check.value;
  return 'problem' in c ? { code: c.problem, ...(c.earliestMs !== undefined ? { earliestMs: c.earliestMs } : {}) } : undefined;
});
const earliestMs = computed(() => (props.now ?? Date.now)() + BACKUP_MIN_DELAY_MS);

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const dayFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const momentFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function formatDay(ms: number): string {
  return dayFormatter.format(new Date(ms));
}
function formatMoment(ms: number): string {
  return momentFormatter.format(new Date(ms));
}

const base = `create-backup-${useId()}`;
const ids = { holders: `${base}-holders`, terms: `${base}-terms`, know: `${base}-know` };
</script>

<style scoped>
.backup-step {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.backup-step__intro {
  margin: 0;
}
.backup-step__when {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--g-s-3);
}
.backup-step__rules {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding-left: var(--g-s-4);
}
</style>
