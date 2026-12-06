<template>
  <BaseDialog :is-open="isOpen" size="sm" :min-height="0" :title="$t(`gerovault.keyless.qr.${role}Title`)" :subtitle="$t('gerovault.keyless.qr.subtitle')" @close="close()">
    <div class="keyless-qr" data-test="keyless-qr">
      <figure v-if="current" class="keyless-qr__code">
        <canvas ref="canvas" class="keyless-qr__canvas" role="img" :aria-label="$t('gerovault.invite.qr.codeLabel')" data-test="keyless-qr-code" />
        <figcaption class="t-caption gvc-muted" role="timer" aria-live="off">{{ $t('gerovault.invite.qr.worksOnce', { left: countdown(current.expiresAt, now) }) }}</figcaption>
      </figure>
      <div v-else-if="loading" class="g-skeleton keyless-qr__skeleton" role="status" :aria-label="$t('common.loading')"></div>
      <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert">
        {{ $t(inviteProblemKey(problem)) }}
        <div><GButton tier="tertiary" compact :loading="loading" data-test="keyless-qr-retry" @click="fresh()">{{ $t('common.retry') }}</GButton></div>
      </GNote>
      <p class="t-caption gvc-muted">{{ $t(`gerovault.keyless.qr.${role}After`) }}</p>
      <div class="keyless-qr__actions">
        <GButton tier="primary" data-test="keyless-qr-done" @click="close()">{{ $t('common.done') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { drawVerificationQr } from '@/modules/gerovault/create/verificationQr';
import type { LinkAnswer, SetupViewModel } from './inviteClient';
import { countdown } from './inviteTime';
import { inviteProblemKey } from './messages';

/**
 * A one-time QR for a viewer or a proposer (GV-153): scanned with Gero on their device, it opens the
 * invitation in its role. A code lives ten minutes; a new one is made when it runs out. Joining by
 * it verifies nothing: the keyless device compares the vault's number with the initiator afterwards.
 */
const props = defineProps<{
  isOpen: boolean;
  role: 'viewer' | 'proposer';
  makeLink: (kind: 'qr', role: 'viewer' | 'proposer') => Promise<LinkAnswer | null>;
  /** The code of the last failure, when `makeLink` answered nothing. */
  problemOf: () => string | null;
  /** The setup as it is read now: a code someone joined through is replaced by a new one. */
  setup: SetupViewModel | null;
  /** Withdraws a code still open when the dialog closes. */
  withdraw: (joinTokenHash: string) => Promise<void>;
}>();
const emit = defineEmits<{ (e: 'close'): void }>();

const current = ref<LinkAnswer | null>(null);
const loading = ref(false);
const problem = ref<string | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;

async function fresh(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  problem.value = null;
  try {
    const answer = await props.makeLink('qr', props.role);
    if (!answer) {
      problem.value = props.problemOf() ?? 'SERVER';
      // A dead code is not left on screen.
      current.value = null;
      return;
    }
    current.value = answer;
    await nextTick();
    if (canvas.value) await drawVerificationQr(canvas.value, answer.payload, 220).catch(() => undefined);
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void fresh();
  ticker = setInterval(() => {
    now.value = Date.now();
    // A code that ran out is replaced while the dialog is open; after a failure only Retry asks again.
    if (current.value && !problem.value && !loading.value && now.value >= current.value.expiresAt) void fresh();
  }, 1000);
});

// Someone joined through this code: one code, one person, so a new one replaces it.
watch(() => props.setup?.links, links => {
  const shown = current.value;
  if (shown && links?.some(l => l.joinTokenHash === shown.joinTokenHash && l.state !== 'open')) void fresh();
});

/** Closing withdraws a code still open: it lives nowhere but on this screen. */
function close(): void {
  const shown = current.value;
  if (shown && props.setup?.links.some(l => l.joinTokenHash === shown.joinTokenHash && l.state === 'open')) void props.withdraw(shown.joinTokenHash).catch(() => undefined);
  current.value = null;
  emit('close');
}
onBeforeUnmount(() => { if (ticker) clearInterval(ticker); });
</script>

<style scoped>
.keyless-qr {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.keyless-qr p {
  margin: 0;
}
.keyless-qr__code {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--g-s-2);
  margin: 0;
}
.keyless-qr__canvas {
  width: 220px;
  height: 220px;
}
.keyless-qr__skeleton {
  width: 220px;
  height: 220px;
  align-self: center;
  border-radius: var(--g-r-card);
}
.keyless-qr__actions {
  display: flex;
  justify-content: flex-end;
}
</style>
