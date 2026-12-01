<template>
  <!-- The dated backup path's countdown (GV-70), as the design canvas draws "Vault: the dated backup
       path": always the real date beside the count, the reminders, and Renew. -->
  <section class="glass-panel vault-backup" :aria-labelledby="titleId" data-test="vault-backup-countdown">
    <div class="vault-backup__head">
      <h2 :id="titleId" class="t-heading">{{ $t('gerovault.backup.title') }}</h2>
      <StateChip :tone="phase === 'far' ? 'success' : 'warning'" data-test="vault-backup-pill">{{ pillText }}</StateChip>
    </div>

    <div class="vault-backup__count">
      <span class="t-display g-num" data-test="vault-backup-days">{{ phase === 'passed' ? $t('gerovault.backup.open') : $t('gerovault.backup.days', { n: countdown.daysLeft }) }}</span>
      <span class="t-body" data-test="vault-backup-date">{{ phase === 'passed' ? $t('gerovault.backup.since', { date: moment(countdown.opensAtMs) }) : moment(countdown.opensAtMs) }}</span>
    </div>
    <div v-if="progress !== undefined" class="vault-backup__bar" role="img" :aria-label="$t('gerovault.backup.barLabel', { n: countdown.daysLeft })">
      <i :class="{ 'vault-backup__bar--warn': phase !== 'far' }" :style="{ width: `${progress}%` }"></i>
    </div>
    <p class="t-caption vault-backup__muted">{{ $t('gerovault.backup.fixed', { date: day(record.createdAt) }) }}</p>

    <GNote v-if="status.movedTo" icon="mdi-swap-horizontal" role="status" data-test="vault-backup-moved">
      {{ $t(phase === 'passed' ? 'gerovault.backup.movedPassed' : 'gerovault.backup.moved', { date: moment(countdown.opensAtMs) }) }}
    </GNote>
    <GNote v-else-if="phase === 'passed'" tone="warning" icon="mdi-alert-outline" role="status" data-test="vault-backup-passed">
      {{ $t('gerovault.backup.passed', { date: moment(countdown.opensAtMs), threshold: backup.threshold, holders: backup.holderCount }) }}
    </GNote>
    <GNote v-else-if="phase === 'soon'" tone="warning" icon="mdi-clock-alert-outline" role="status" data-test="vault-backup-soon">
      {{ $t('gerovault.backup.soon', { n: countdown.daysLeft, threshold: backup.threshold, holders: backup.holderCount }) }}
    </GNote>

    <!-- A backup holder (GV-71): the claim, which before the date shows the date and nothing to sign. -->
    <div v-if="isHolder" class="vault-backup__actions">
      <GButton :tier="phase === 'passed' ? 'primary' : 'secondary'" compact data-test="vault-backup-claim" @click="emit('claim')">{{ $t('gerovault.claim.open') }}</GButton>
    </div>
    <div v-else-if="!status.movedTo && record.status === 'accepted'" class="vault-backup__actions">
      <GButton v-if="phase === 'passed'" tier="primary" compact :to="migrateTo" data-test="vault-backup-move">{{ $t('gerovault.backup.moveAction') }}</GButton>
      <GButton v-else tier="primary" compact :to="renewTo" data-test="vault-backup-renew">{{ $t('gerovault.backup.renew') }}</GButton>
    </div>

    <div class="vault-backup__reminders">
      <span class="t-label">{{ $t('gerovault.backup.remindersTitle') }}</span>
      <ol class="vault-backup__steps" data-test="vault-backup-reminders">
        <li v-for="r in countdown.reminders" :key="r.days" class="vault-backup__step" :class="{ 'vault-backup__step--done': r.reached }">
          <span class="t-body-sm">{{ $t('gerovault.backup.reminderDays', { n: r.days }) }}</span>
          <span class="t-caption vault-backup__muted">{{ day(r.atMs) }}</span>
        </li>
      </ol>
      <p class="t-caption vault-backup__muted">{{ $t('gerovault.backup.remindersHint') }}</p>
    </div>

    <dl v-if="detailsVisible" class="vault-backup__details t-caption" data-test="vault-backup-details">
      <dt>{{ $t('gerovault.create.backup.slot') }}</dt>
      <dd class="g-mono">{{ backup.afterSlot.toLocaleString('en-US') }}</dd>
    </dl>
    <p class="t-caption vault-backup__muted">{{ $t('gerovault.backup.theft', { threshold: facts.template.threshold }) }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { VaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import type { BackupCountdown, VaultBackupStatus } from './backupCountdown';

defineOptions({ name: 'VaultBackupCountdown' });

const props = defineProps<{
  record: VaultRecord;
  facts: VaultFacts;
  status: VaultBackupStatus;
  detailsVisible: boolean;
}>();

const emit = defineEmits<{ claim: [] }>();
/** This wallet holds one of the vault's backup keys, not an owner key. */
const isHolder = computed(() => props.record.participants.some(p => p.self === true && p.role === 'backupHolder'));

const DAY_MS = 86_400_000;
const { t } = useTranslation();
const countdown = computed<BackupCountdown>(() => props.status.countdown);
const phase = computed(() => countdown.value.phase);
const backup = computed(() => props.facts.template.backup ?? { threshold: 0, holderCount: 0, afterSlot: props.status.afterSlot });

const pillText = computed(() => {
  if (phase.value === 'passed') return t('gerovault.backup.pillPassed');
  if (phase.value === 'soon') return t('gerovault.backup.pillSoon', { n: countdown.value.daysLeft });
  return t('gerovault.backup.pillFar');
});

/** How much of the wait since the vault was stored has gone by, in percent (at least 1, to be seen). */
const progress = computed(() => {
  const total = countdown.value.opensAtMs - props.record.createdAt;
  if (!(total > 0)) return undefined;
  const left = Math.min(total, countdown.value.daysLeft * DAY_MS);
  return Math.min(100, Math.max(1, Math.round(((total - left) / total) * 100)));
});

const renewTo = computed(() => ({ name: GEROVAULT_CREATE_ROUTE, query: { renew: props.record.vaultId } }));
const migrateTo = computed(() => ({ name: GEROVAULT_TAB_ROUTES.settings, params: { vaultId: props.record.vaultId }, query: { migrate: '1' } }));

const dayFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const momentFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const day = (ms: number) => dayFormatter.format(new Date(ms));
const moment = (ms: number) => momentFormatter.format(new Date(ms));

const titleId = `vault-backup-${useId()}`;
</script>

<style scoped>
.vault-backup {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.vault-backup__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.vault-backup__head h2 {
  margin: 0;
}
.vault-backup__count {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--g-s-4);
}
.vault-backup__bar {
  height: 6px;
  border-radius: var(--g-r-pill);
  background: var(--g-hairline-1);
  overflow: hidden;
}
.vault-backup__bar i {
  display: block;
  height: 100%;
  border-radius: var(--g-r-pill);
  background: var(--g-accent);
}
.vault-backup__bar i.vault-backup__bar--warn {
  background: var(--g-warning);
}
.vault-backup__muted {
  margin: 0;
  color: var(--g-text-2);
}
.vault-backup__actions {
  display: flex;
  justify-content: flex-end;
}
.vault-backup__reminders {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.vault-backup__steps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.vault-backup__step {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
}
.vault-backup__step--done {
  border-color: var(--g-accent);
}
.vault-backup__details {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--g-s-1) var(--g-s-3);
  margin: 0;
}
.vault-backup__details dd {
  margin: 0;
}
</style>
