<template>
  <!-- Where the invitations stand, right under the cosigner cards: waiting (the page updates by
       itself), or everyone joined with the next step here, not only in the footer far below. -->
  <section v-if="ready" class="glass-panel invite-status" role="status" data-test="create-everyone-joined">
    <v-icon class="invite-status__done" aria-hidden="true">mdi-check-circle-outline</v-icon>
    <p class="t-body-sm">{{ $t('gerovault.invite.setup.everyoneJoined') }}</p>
    <GButton tier="primary" :loading="building" data-test="create-everyone-joined-continue" @click="emit('continue')">
      {{ $t('gerovault.invite.setup.toVerify') }}
    </GButton>
  </section>
  <section v-else-if="waiting" class="glass-panel invite-status" role="status" data-test="create-waiting">
    <v-progress-circular indeterminate :size="18" :width="2" color="var(--g-accent)" aria-hidden="true" />
    <p class="t-body-sm">{{ $t('gerovault.invite.setup.waiting') }}</p>
    <GButton tier="tertiary" compact :loading="checking" :disabled="rateLimited" data-test="create-check-now" @click="checkNow()">
      {{ $t('gerovault.invite.setup.checkNow') }}
    </GButton>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import type { SlotView } from './inviteClient';

const props = defineProps<{
  /** The setup's places; none before an invitation went out. */
  slots: readonly Pick<SlotView, 'status'>[];
  /** Every cosigner's keys are in: the next step can start. */
  ready: boolean;
  building: boolean;
  /** gero-sync asked to wait: "Check now" waits too. */
  rateLimited: boolean;
  /** Asks gero-sync now instead of waiting for the next poll (a push usually comes first). */
  refresh: () => Promise<void>;
}>();
const emit = defineEmits<{ (e: 'continue'): void }>();

/** An invitation is out and nobody has answered it yet. */
const waiting = computed(() => props.slots.some(s => s.status === 'waiting'));
const checking = ref(false);

async function checkNow(): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  try {
    await props.refresh();
  } finally {
    checking.value = false;
  }
}
</script>

<style scoped>
.invite-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
}
.invite-status p {
  flex: 1 1 240px;
  margin: 0;
}
.invite-status__done {
  color: var(--g-success);
}
</style>
