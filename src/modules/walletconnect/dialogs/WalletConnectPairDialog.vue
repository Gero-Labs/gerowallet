<template>
  <BaseDialog
    :isOpen="modelValue"
    @close="close"
    :img="walletConnectLogo"
    imgColor="var(--g-accent)"
    :title="$t('walletConnect.walletConnect')"
    :subtitle="unavailable || stage ? undefined : $t('walletConnect.pairSubtitle')"
    size="sm"
    :min-height="0"
    :loading="loading"
  >
    <v-card-text v-if="unavailable" class="px-0" role="status">
      <p>{{ $t('walletConnect.error.noProjectId') }}</p>
      <details class="mt-3">
        <summary>{{ $t('walletConnect.supportDetails') }}</summary>
        <code>{{ WC_ERROR.NO_PROJECT_ID }}</code>
      </details>
    </v-card-text>
    <v-card-text v-else-if="stage" class="px-0 text-center" role="status" aria-live="polite">
      <v-progress-circular v-if="stage === 'waiting' || stage === 'reviewing'" indeterminate size="24" />
      <v-icon v-else-if="stage === 'connected'" color="success">mdi-check-circle-outline</v-icon>
      <p class="mt-2">{{ $t(stageKeys[stage]) }}</p>
    </v-card-text>
    <v-card-text v-else class="px-0 pt-2 pb-0" style="min-height: 0;">
      <p v-if="serviceError" class="t-body-sm mb-2" role="alert">{{ $t(serviceError) }}</p>
      <v-tabs
        v-model="tab"
        grow
        bg-color="transparent"
        color="var(--g-accent)"
        slider-color="var(--g-accent)"
        class="wc-tabs mb-4"
      >
        <v-tab class="wc-tab">{{ $t('walletConnect.connectViaPaste') }}</v-tab>
        <v-tab class="wc-tab">{{ $t('walletConnect.connectViaScan') }}</v-tab>
      </v-tabs>

      <v-window v-model="tab" class="transparent">
        <!-- Paste URI -->
        <v-window-item>
          <!-- Caption above the field instead of a floating label: outlined
               fields mounted inside a dialog compute a zero-width label notch,
               so the border strikes through the label text. -->
          <label class="t-label wc-input-label" for="wc-uri-input">
            {{ $t('walletConnect.pasteUri') }}
          </label>
          <v-text-field
            id="wc-uri-input"
            v-model="uri"
            type="password"
            autocomplete="off"
            spellcheck="false"
            :placeholder="$t('walletConnect.uriPlaceholder')"
            variant="outlined"
            density="compact"
            clearable
            hide-details="auto"
            :error-messages="errorMessage"
            class="wc-input"
            @keyup.enter="pair"
          />
        </v-window-item>

        <!-- QR Scanner -->
        <v-window-item>
          <div v-if="modelValue && tab === 1" class="wc-scanner">
            <AnimatedQRScanner
              ref="scanner"
              mode="text"
              @scan="onQrScan"
              @error="qrError = 'walletConnect.scanFailed'"
            />
          </div>
          <div v-if="qrError" class="text-center mt-2">
            <p role="alert" class="t-caption delta-down">{{ $t(qrError) }}</p>
            <GButton class="mt-2" data-test="wc-scan-again" @click="scanAgain">{{ $t('walletConnect.scanAgain') }}</GButton>
          </div>
        </v-window-item>
      </v-window>
    </v-card-text>

    <v-card-actions v-if="unavailable || stage" class="px-0 pb-0">
      <GButton block @click="close">{{ $t('common.close') }}</GButton>
    </v-card-actions>
    <v-card-actions v-else-if="tab === 0" class="px-0 pt-4 pb-0">
      <GButton
        tier="primary"
        block
        :disabled="!topic || !!invalidated"
        :loading="loading"
        @click="pair"
      >
        {{ $t('walletConnect.reviewRequest') }}
      </GButton>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { computed, ref, watch } from 'vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import AnimatedQRScanner from '@/shared/components/AnimatedQRScanner.vue';
import assets from '@/utils/assets';
import { pairErrorKey, WC_ERROR } from '@/services/walletConnect/wcErrors';
import { pairingTopic, PROPOSAL_WAIT_MS, WC_PROGRESS, type PairingStage } from '@/services/walletConnect/pairingProgress';
import storeMessaging from '@/services/storeMessaging.service';

const walletConnectLogo = assets.walletConnectLogo;

const { t } = useTranslation();

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

const tab = ref(0);
const uri = ref('');
const loading = ref(false);
const scanner = ref<{ reset: () => void }>();
const qrError = ref('');
const serviceError = ref('');
const unavailable = ref(!(import.meta.env['VITE_WALLETCONNECT_PROJECT_ID'] ?? '').trim());
const stageKeys = {
  waiting: 'walletConnect.waiting',
  reviewing: 'walletConnect.reviewing',
  connected: 'walletConnect.connected',
  timeout: 'walletConnect.timeout',
  rejected: 'walletConnect.rejected',
  failed: 'walletConnect.pairingFailed',
};
const stage = ref<PairingStage | 'waiting'>();
const invalidLinks = ref(new Map<string, string>());
const link = computed(() => (uri.value ?? '').trim());
const topic = computed(() => pairingTopic(link.value));
const invalidated = computed(() => invalidLinks.value.get(topic.value));
const errorMessage = computed(() => invalidated.value ? t(invalidated.value)
  : link.value && !topic.value ? t('walletConnect.invalidUri') : '');

let requestId: string | undefined;
let timeout: ReturnType<typeof setTimeout>;
function endAttempt() {
  clearTimeout(timeout);
  requestId = undefined;
  loading.value = false;
}

function progress(next: PairingStage | 'waiting') {
  clearTimeout(timeout);
  loading.value = false;
  stage.value = next;
  if (next === 'waiting' || next === 'reviewing') {
    // Also recover if the worker or its store port goes away during pairing.
    timeout = setTimeout(() => progress('timeout'), next === 'waiting' ? PROPOSAL_WAIT_MS : 300_000);
  } else {
    endAttempt();
  }
}

watch(() => props.modelValue, (open, _, onCleanup) => {
  if (!open) return;
  tab.value = 0;
  qrError.value = '';
  serviceError.value = '';
  stage.value = undefined;
  const unsubscribe = storeMessaging.subscribe(WC_PROGRESS, update => {
    if (!requestId || update['id'] !== requestId) return;
    const next = update['stage'];
    if (next === 'reviewing' || next === 'connected' || next === 'rejected' || next === 'failed' || next === 'timeout') {
      progress(next);
    }
  });
  onCleanup(() => {
    unsubscribe();
    endAttempt();
    invalidLinks.value.clear();
    uri.value = '';
  });
}, { immediate: true });

watch(link, () => {
  endAttempt();
  serviceError.value = '';
}, { flush: 'sync' });
watch(tab, () => { qrError.value = ''; });

async function pair() {
  if (!props.modelValue || unavailable.value || loading.value || stage.value || !topic.value || invalidated.value) return;
  const id = crypto.randomUUID();
  requestId = id;
  loading.value = true;
  serviceError.value = '';
  timeout = setTimeout(() => progress('timeout'), PROPOSAL_WAIT_MS);
  let response: { data?: { success?: boolean; error?: string } } | undefined;
  try {
    response = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.WC_PAIR,
      id,
      data: { uri: link.value },
    }) as typeof response;
  } catch { /* No response uses the generic localized failure below. */ }
  if (id !== requestId || stage.value) return;
  if (response?.data?.success) {
    progress('waiting');
    return;
  }
  endAttempt();
  const error = response?.data?.error;
  if (error === WC_ERROR.NO_PROJECT_ID) unavailable.value = true;
  else if (error === WC_ERROR.PAIR_EXPIRED || error === WC_ERROR.PAIR_USED) invalidLinks.value.set(topic.value, pairErrorKey(error));
  else serviceError.value = pairErrorKey(error);
}

function onQrScan(text: string) {
  if (!pairingTopic(text.trim())) {
    qrError.value = 'walletConnect.invalidQr';
    return;
  }
  uri.value = text;
  tab.value = 0;
  void pair();
}

function scanAgain() {
  qrError.value = '';
  scanner.value?.reset();
}

const close = () => {
  emit('update:modelValue', false);
};
</script>

<style scoped lang="scss">
.wc-tabs {
  border-bottom: 1px solid var(--g-hairline-1);
}

.wc-tab {
  text-transform: none;
  letter-spacing: 0;
  font-weight: 600;
  font-size: 13.5px;
  color: var(--g-text-3);
}

.wc-tab.v-tab--selected {
  color: var(--g-text-1);
}

.wc-input-label {
  display: block;
  margin-bottom: var(--g-s-1);
  color: var(--g-text-2);
}

.wc-input {
  padding-top: var(--g-s-2);
}

.wc-input :deep(.v-field) {
  border-radius: var(--g-r-control);
}

.wc-scanner {
  min-height: 300px;
  border-radius: var(--g-r-card);
  overflow: hidden;
}
</style>
