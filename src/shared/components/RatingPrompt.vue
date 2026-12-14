<template>
  <BaseDialog
    :isOpen="open"
    @close="notNow"
    icon="mdi-star-outline"
    :title="$t('ratingPrompt.title')"
    :subtitle="$t('ratingPrompt.body')"
    size="sm"
    :min-height="0"
  >
    <v-card-actions class="px-0 pt-4 pb-0 rating-prompt__actions">
      <GButton tier="secondary" data-test="rating-prompt-not-now" @click="notNow()">{{ $t('notify.intro.notNow') }}</GButton>
      <GButton tier="primary" data-test="rating-prompt-rate" @click="rate()">{{ $t('ratingPrompt.rate') }}</GButton>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
// The rating prompt (services/ratingPrompt): once the wallet has worked for someone a few
// times, ask whether they would rate Gero on the Chrome Web Store. The worker decides whether
// it is due and keeps the answers; this page asks once per load, after the wallet is unlocked
// and while no other dialog is up. "Rate Gero" opens the listing's reviews in a new tab;
// "Not now", Escape and the scrim put it off (once more a month later, then never).
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { CHROME_WEB_STORE_REVIEWS_URL } from '@/config/storeLinks';
import { answerRatingPrompt, ratingPromptDueNow } from '@/services/ratingPrompt/ratingPromptClient';

const props = defineProps<{ suppressed?: boolean }>();
const emit = defineEmits<{ (e: 'open-change', open: boolean): void }>();

/** Let the page settle, and any dialog it opens on its own come first. */
const SETTLE_MS = 1_500;

const unlocked = computed(() => !!walletStore.loggedWallet && !walletStore.isLocked);
const ready = computed(() => unlocked.value && !props.suppressed && featureFlagsStore.isRatingPromptEnabled());
const due = ref(false);
const answered = ref(false);
let checked = false;
let timer: ReturnType<typeof setTimeout> | null = null;

const open = computed(() => due.value && !answered.value && ready.value);
watch(open, (v) => emit('open-change', v));

watch(ready, (isReady) => {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!isReady || checked) return;
  timer = setTimeout(() => {
    timer = null;
    if (checked || !ready.value) return;
    checked = true;
    void ratingPromptDueNow().then((isDue) => { due.value = isDue; });
  }, SETTLE_MS);
}, { immediate: true });

onBeforeUnmount(() => { if (timer) clearTimeout(timer); });

function rate(): void {
  if (answered.value) return;
  answered.value = true;
  answerRatingPrompt('rated');
  window.open(CHROME_WEB_STORE_REVIEWS_URL, '_blank', 'noopener,noreferrer');
}

function notNow(): void {
  if (answered.value) return;
  answered.value = true;
  answerRatingPrompt('dismissed');
}
</script>

<style scoped lang="scss">
.rating-prompt__actions {
  display: flex;
  gap: var(--g-s-2);
  justify-content: flex-end;
}
</style>
