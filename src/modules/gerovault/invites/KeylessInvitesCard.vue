<template>
  <section class="glass-panel keyless-card" :aria-labelledby="headingId" data-test="keyless-card">
    <header class="keyless-card__head">
      <h2 :id="headingId" class="t-heading">{{ $t('gerovault.keyless.title') }}</h2>
      <span class="gvc-chip t-caption">{{ $t('gerovault.keyless.optional') }}</span>
    </header>
    <p class="t-body-sm gvc-muted keyless-card__lead">{{ $t('gerovault.keyless.lead') }}</p>

    <div class="keyless-card__roles">
      <section v-for="role in ROLES" :key="role" class="glass-tier keyless-card__role" :data-test="`keyless-${role}`">
        <div class="keyless-card__role-head">
          <v-icon size="small" aria-hidden="true">{{ role === 'viewer' ? 'mdi-eye-outline' : 'mdi-pencil-outline' }}</v-icon>
          <h3 class="t-body">{{ $t(`gerovault.keyless.${role}s`) }}</h3>
        </div>
        <ul class="keyless-card__can t-body-sm gvc-muted">
          <li v-for="line in canLines(role)" :key="line">{{ line }}</li>
        </ul>
        <ul v-if="joinersOf(role).length" class="keyless-card__people">
          <li v-for="k in joinersOf(role)" :key="k.deviceId" class="keyless-card__person" :data-test="`keyless-joiner-${k.deviceId}`">
            <span class="keyless-card__who">
              <span class="t-body-sm">{{ displayLabel(k.label) }}</span>
              <span v-if="role === 'proposer' && (k.status === 'joined' || k.status === 'signed')" class="t-caption gvc-faint">
                {{ $t('gerovault.keyless.admittedBy', { need: threshold, count: Math.min(k.admittedBy, threshold) }) }}
              </span>
            </span>
            <span class="keyless-card__person-end">
              <!-- The initiator admits each one itself (fail closed): unticked, it never joins. -->
              <v-checkbox
                v-if="!started"
                :model-value="k.initiatorAdmits"
                :label="$t('gerovault.keyless.admitHere')"
                density="compact"
                hide-details
                :disabled="busy"
                :data-test="`keyless-admit-${k.deviceId}`"
                @update:model-value="emit('admit', k.deviceId, $event === true)"
              />
              <span class="gvc-chip t-caption" :class="chipTone(k.status)">{{ $t(`gerovault.keyless.status.${k.status}`) }}</span>
              <GButton
                v-if="!started"
                tier="tertiary"
                compact
                :disabled="busy"
                :aria-label="$t('gerovault.keyless.removeName', { name: displayLabel(k.label) })"
                data-test="keyless-remove"
                @click="emit('remove', k.deviceId)"
              >
                {{ $t('gerovault.keyless.remove') }}
              </GButton>
            </span>
          </li>
        </ul>
        <div v-if="!started" class="keyless-card__actions">
          <GButton tier="secondary" compact :disabled="busy" :data-test="`keyless-qr-${role}`" @click="emit('show-qr', role)">
            <v-icon size="small" start aria-hidden="true">mdi-qrcode</v-icon>{{ $t('gerovault.keyless.showQr') }}
          </GButton>
          <GButton tier="tertiary" compact :disabled="busy" :loading="copying === role" :data-test="`keyless-link-${role}`" @click="copy(role)">
            <v-icon size="small" start aria-hidden="true">mdi-link-variant</v-icon>{{ $t('gerovault.keyless.copyLink') }}
          </GButton>
        </div>
        <p v-if="copied === role" class="t-caption gvc-muted" role="status" :data-test="`keyless-link-copied-${role}`">{{ $t('gerovault.keyless.linkCopied') }}</p>
        <p v-else-if="copyFailed === role" class="t-caption gvc-error" role="alert" :data-test="`keyless-link-failed-${role}`">{{ $t('gerovault.keyless.linkNotCopied') }}</p>
      </section>
    </div>

    <p v-if="!started && (setup.keyless?.length ?? 0) > 0" class="t-caption gvc-muted" data-test="keyless-admit-note">{{ $t('gerovault.keyless.admitNote') }}</p>

    <!-- The rule people most often get wrong, said where they decide (decision (i)). -->
    <GNote icon="mdi-information-outline" data-test="keyless-enforced">
      <strong>{{ $t('gerovault.keyless.enforced') }}</strong>
      {{ $t('gerovault.keyless.enforcedText', { threshold, owners }) }}
    </GNote>

    <GNote v-if="waiting > 0" icon="mdi-timer-sand" role="status" data-test="keyless-waiting">
      {{ $t('gerovault.keyless.waiting', { count: waiting, left: waitingLeft }) }}
      <!-- Leaving them out is for good (they join during setup only): asked once more. -->
      <div v-if="!confirmFinish">
        <GButton tier="tertiary" compact :disabled="busy" data-test="keyless-finish-now" @click="confirmFinish = true">{{ $t('gerovault.keyless.finishNow') }}</GButton>
      </div>
      <div v-else class="keyless-card__confirm">
        <span class="t-body-sm">{{ $t('gerovault.keyless.finishConfirm') }}</span>
        <GButton tier="tertiary" compact :disabled="busy" data-test="keyless-finish-cancel" @click="confirmFinish = false">{{ $t('common.cancel') }}</GButton>
        <GButton tier="secondary" compact :disabled="busy" data-test="keyless-finish-confirm" @click="confirmFinish = false; emit('finish-now')">{{ $t('gerovault.keyless.finishNow') }}</GButton>
      </div>
    </GNote>
    <p v-else-if="!started" class="t-caption gvc-faint">{{ $t('gerovault.keyless.leftOutNote') }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { displayLabel } from '@/shared/gerovault';
import { MAX_OPEN_PER_PROPOSER } from '@/shared/gerovault/proposals/constants';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { KeylessJoinerView, LinkAnswer, SetupViewModel } from './inviteClient';
import { timeLeft } from './inviteTime';

/**
 * Create a vault, "Who else can see or prepare requests" (GV-153, approved canvas): viewers and
 * proposers, invited by QR or link, with what each role may do in plain words and the rule that the
 * Gero apps enforce the roles, not the chain. Each joiner shows where it stands; before the bindings
 * round one can be removed, and while the round waits for them the initiator can finish without them.
 */
const props = defineProps<{
  setup: SetupViewModel;
  busy: boolean;
  makeLink: (kind: 'link', role: 'viewer' | 'proposer') => Promise<LinkAnswer | null>;
  now: number;
}>();
const emit = defineEmits<{
  (e: 'show-qr', role: 'viewer' | 'proposer'): void;
  (e: 'remove', deviceId: string): void;
  (e: 'admit', deviceId: string, admit: boolean): void;
  (e: 'finish-now'): void;
}>();
const confirmFinish = ref(false);
const { t } = useTranslation();
const headingId = useId();

const ROLES = ['viewer', 'proposer'] as const;
const threshold = computed(() => props.setup.threshold);
const owners = computed(() => props.setup.owners);
/** The bindings round started: nobody joins or leaves any more. */
const started = computed(() => props.setup.relay !== undefined && props.setup.relay.status !== 'locked');
const waiting = computed(() => (props.setup.relay?.status === 'bindings' ? props.setup.relay.keylessWaiting ?? 0 : 0));
const waitingLeft = computed(() => {
  const until = props.setup.relay?.keylessUntil;
  if (until === undefined) return '';
  const left = timeLeft(until, props.now);
  return t(left.key, { n: left.n });
});

function canLines(role: 'viewer' | 'proposer'): string[] {
  return role === 'viewer'
    ? [t('gerovault.keyless.viewer.can1'), t('gerovault.keyless.viewer.can2'), t('gerovault.keyless.viewer.can3')]
    : [t('gerovault.keyless.proposer.can1'), t('gerovault.keyless.proposer.can2', { threshold: threshold.value, owners: owners.value }), t('gerovault.keyless.proposer.can3', { max: MAX_OPEN_PER_PROPOSER })];
}

const joinersOf = (role: 'viewer' | 'proposer'): readonly KeylessJoinerView[] => (props.setup.keyless ?? []).filter(k => k.role === role);

function chipTone(status: KeylessJoinerView['status']): string {
  if (status === 'included' || status === 'ready') return 'gvc-chip--ok';
  if (status === 'leftOut') return '';
  return 'gvc-chip--wait';
}

const copying = ref<'viewer' | 'proposer' | null>(null);
const copied = ref<'viewer' | 'proposer' | null>(null);
const copyFailed = ref<'viewer' | 'proposer' | null>(null);
/** The last link made per role while it is still open: copying again reuses it, never mints another. */
const lastLink = new Map<'viewer' | 'proposer', LinkAnswer>();
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copy(role: 'viewer' | 'proposer'): Promise<void> {
  if (copying.value) return;
  copying.value = role;
  copied.value = null;
  copyFailed.value = null;
  try {
    const kept = lastLink.get(role);
    const open = kept && props.setup.links.some(l => l.joinTokenHash === kept.joinTokenHash && l.state === 'open');
    const link = open ? kept : await props.makeLink('link', role);
    if (!link) return;
    lastLink.set(role, link);
    if (!navigator.clipboard) throw new Error('no clipboard');
    await navigator.clipboard.writeText(link.url);
    copied.value = role;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copied.value = null; }, 8000);
  } catch {
    copyFailed.value = role;
  } finally {
    copying.value = null;
  }
}
onBeforeUnmount(() => { if (copiedTimer) clearTimeout(copiedTimer); });
</script>

<style scoped>
.keyless-card {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.keyless-card p,
.keyless-card h2,
.keyless-card h3 {
  margin: 0;
}
.keyless-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.keyless-card__roles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--g-s-3);
}
.keyless-card__role {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.keyless-card__role-head {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
.keyless-card__can {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin: 0;
  padding-left: var(--g-s-4);
}
.keyless-card__people {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.keyless-card__person {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  padding: var(--g-s-2) 0;
  border-top: 1px solid var(--g-hairline-1);
}
.keyless-card__who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.keyless-card__person-end,
.keyless-card__actions,
.keyless-card__confirm {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
</style>
