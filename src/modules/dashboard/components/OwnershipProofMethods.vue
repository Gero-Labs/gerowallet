<template>
  <fieldset class="methods">
    <legend class="t-body">{{ t('settings.ownership.method.title') }}</legend>
    <div class="methods-list">
      <label
        v-for="option in options"
        :key="option.id"
        class="method"
        :class="{ selected: modelValue === option.id }"
      >
        <input
          type="radio"
          name="ownership-method"
          :value="option.id"
          :checked="modelValue === option.id"
          @change="emit('update:modelValue', option.id)"
        />
        <v-icon class="method-icon" size="19" aria-hidden="true">{{ option.icon }}</v-icon>
        <span class="method-name t-body">
          {{ t('settings.ownership.method.' + option.id) }}
          <span v-if="faster === option.id" class="t-caption faster">
            {{ t('settings.ownership.method.faster') }}
          </span>
        </span>
        <span class="t-body-sm method-time g-num">{{ estimate(option.id) }}</span>
      </label>
    </div>
    <p class="t-caption mt-2 mb-0">{{ t('settings.ownership.method.timing', { hardware: benchmark.hardware }) }}</p>
  </fieldset>

  <div v-if="modelValue === 'browser'" class="method-note">
    <v-icon aria-hidden="true" size="19">mdi-download-outline</v-icon>
    <div>
      <p class="t-body-sm">{{ t('settings.ownership.download', browserTimes) }}</p>
      <p class="t-caption">{{ t('settings.ownership.privacy') }}</p>
    </div>
  </div>
  <div v-else class="native">
    <div class="method-note">
      <v-icon aria-hidden="true" size="19">mdi-key-outline</v-icon>
      <div>
        <p class="t-body-sm">{{ t('settings.ownership.method.disclosure') }}</p>
        <p class="t-caption">{{ t('settings.ownership.method.trust') }}</p>
      </div>
    </div>
    <p v-if="modelValue === 'cuda'" class="t-body-sm mb-2">{{ t('settings.ownership.method.gpu') }}</p>
    <div v-if="busy === 'check'" class="status t-body-sm" role="status">
      <v-progress-circular indeterminate size="16" width="2" color="var(--g-accent)" />
      {{ t('settings.ownership.method.checking') }}
    </div>
    <template v-else-if="status?.paired">
      <div class="status">
        <span v-if="usable" role="status" class="ready t-body-sm">
          <v-icon size="17" aria-hidden="true">mdi-check-circle-outline</v-icon>
          {{ t('settings.ownership.method.paired') }}
          <span v-if="modelValue === 'cuda' && status.device"> · {{ status.device }}</span>
        </span>
        <span v-else class="t-body-sm" role="status">
          {{ t(status.available ? 'settings.ownership.method.noGpu' : 'settings.ownership.error.nativeUnavailable') }}
        </span>
        <GButton v-if="!usable" compact :disabled="!!busy" @click="check(true)">{{ t('common.retry') }}</GButton>
        <GButton compact tier="tertiary" :loading="busy === 'forget'" @click="forget">
          {{ t('settings.ownership.method.forget') }}
        </GButton>
      </div>
    </template>
    <template v-else>
      <h4 class="t-body mb-1">{{ t('settings.ownership.method.setup') }}</h4>
      <p class="t-body-sm mb-2">{{ t('settings.ownership.method.install') }}</p>
      <div class="command">
        <code>{{ command }}</code>
        <CopyButton :value="command" :label="t('settings.ownership.method.copyCommand')" small />
      </div>
      <p class="t-body-sm mt-2 mb-3">{{ t('settings.ownership.method.paste') }}</p>
      <form class="pair" autocomplete="off" @submit.prevent="pair">
        <v-text-field
          v-model="setupCode"
          type="password"
          :label="t('settings.ownership.method.code')"
          autocomplete="off"
          autocapitalize="off"
          :spellcheck="false"
          :disabled="!!busy"
          density="compact"
          variant="outlined"
          hide-details
        />
        <GButton type="submit" tier="primary" :disabled="!validCode" :loading="busy === 'pair'">
          {{ t('settings.ownership.method.pair') }}
        </GButton>
      </form>
      <p v-if="setupCode && !validCode" class="t-caption mt-2 mb-0">{{ t('settings.ownership.method.format') }}</p>
    </template>
    <p v-if="problem" role="alert" class="t-body-sm problem mt-2 mb-0">{{ t('settings.ownership.method.' + problem) }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { hexToBytes } from '@noble/hashes/utils.js';
import { forgetNative, getNativeStatus, pairNative, type NativeStatus } from '@/chains/cardano/ownership/nativeClient';
import type { OwnershipMethod } from '@/chains/cardano/ownership/protocol';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

const props = defineProps<{ modelValue: OwnershipMethod }>();
const emit = defineEmits<{ 'update:modelValue': [method: OwnershipMethod]; ready: [ready: boolean] }>();
const { t } = useTranslation();
const options = [
  { id: 'browser', icon: 'mdi-web' },
  { id: 'cpu', icon: 'mdi-chip' },
  { id: 'cuda', icon: 'mdi-expansion-card' },
] as const;

// Approximate seconds from a synthetic ownership check, excluding installation.
const benchmark = {
  browser: 60, fallback: 330, cpu: 16, cuda: 12,
  hardware: 'Ryzen 7 9800X3D · RTX 5090 · 64 GB RAM · Windows x64',
};
const browserTimes = {
  fast: benchmark.browser / 60,
  minutes: Math.floor(benchmark.fallback / 60),
  seconds: benchmark.fallback % 60,
};
function estimate(method: OwnershipMethod): string {
  if (method === 'browser') {
    return t(globalThis.crossOriginIsolated === true
      ? 'settings.ownership.method.browserTime' : 'settings.ownership.method.fallbackTime', browserTimes);
  }
  return t('settings.ownership.method.seconds', { seconds: benchmark[method] });
}

const command = '.\\Install-Ownership.ps1 -ExtensionId ' + chrome.runtime.id + ' -ShowPairingCode';
const status = ref<NativeStatus>();
const busy = ref<'check' | 'pair' | 'forget'>();
const setupCode = ref('');
const validCode = computed(() => /^[0-9a-f]{64}$/i.test(setupCode.value.trim()));
const problem = ref('');
const connected = computed(() => status.value?.paired && status.value.available);
const faster = computed(() => {
  if (!connected.value || (status.value?.cuda && benchmark.cuda === benchmark.cpu)) return undefined;
  const native = status.value?.cuda && benchmark.cuda < benchmark.cpu ? 'cuda' : 'cpu';
  const browser = globalThis.crossOriginIsolated === true ? benchmark.browser : benchmark.fallback;
  return benchmark[native] < browser ? native : undefined;
});
const usable = computed(() => !!connected.value && (props.modelValue === 'cpu' ||
  (props.modelValue === 'cuda' && !!status.value?.cuda)));
let pending: AbortController | undefined;

function cancel(): void {
  pending?.abort();
  pending = undefined;
  busy.value = undefined;
  setupCode.value = '';
  problem.value = '';
}

// Only a native selection can check the app. Only a click on Pair or Retry
// can prompt the browser for permission to talk to installed applications.
async function operate(action: NonNullable<typeof busy.value>, askPermission = false): Promise<void> {
  if (busy.value || props.modelValue === 'browser') return;
  const secret = action === 'pair' ? hexToBytes(setupCode.value.trim()) : undefined;
  setupCode.value = '';
  const controller = new AbortController();
  const { signal } = controller;
  pending = controller;
  const wipe = () => secret?.fill(0);
  signal.addEventListener('abort', wipe, { once: true });
  busy.value = action;
  problem.value = '';
  emit('ready', false);
  try {
    if (askPermission) {
      const allowed = await chrome.permissions.request({ permissions: ['nativeMessaging'] });
      if (signal.aborted) return;
      if (!allowed) {
        problem.value = 'permission';
        return;
      }
    }
    if (action === 'forget') {
      await forgetNative();
      if (!signal.aborted) status.value = undefined;
    } else {
      const next = secret ? await pairNative(secret, signal) : await getNativeStatus(signal);
      if (signal.aborted) return;
      status.value = next;
      if (secret && !next.paired) problem.value = 'pairError';
    }
  } catch {
    if (signal.aborted) return;
    if (action !== 'forget') status.value = undefined;
    problem.value = action === 'forget' ? 'forgetError' : action === 'pair' ? 'pairError' : 'checkError';
  } finally {
    wipe();
    signal.removeEventListener('abort', wipe);
    if (!signal.aborted) {
      pending = undefined;
      busy.value = undefined;
      emit('ready', usable.value);
    }
  }
}

function check(retry = false): void { void operate('check', retry); }
function pair(): void { if (validCode.value) void operate('pair', true); }
function forget(): void { void operate('forget'); }

watch(() => props.modelValue, method => {
  cancel();
  if (method !== 'browser') check();
}, { immediate: true });
onBeforeUnmount(cancel);
</script>

<style scoped>
.methods { border: 0; min-width: 0; margin: 0; padding: 0; }
.methods legend, .native h4 { font-weight: 600; color: var(--g-text-1); }
.methods legend { margin-bottom: var(--g-s-2); }
.methods-list { display: grid; gap: var(--g-s-1); }
.method {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--g-s-2);
  min-height: 44px;
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  color: var(--g-text-2);
  cursor: pointer;
}
.method:hover { background: var(--g-raised); }
.method.selected {
  background: color-mix(in srgb, var(--g-accent) 8%, transparent);
  border-color: var(--g-accent);
}
.method:has(input:focus-visible) { outline: 2px solid var(--g-accent); outline-offset: 2px; }
.method input:focus-visible { outline: 0; }
.method input { appearance: auto; width: 15px; height: 15px; accent-color: var(--g-accent); }
.method-name { display: flex; align-items: center; flex-wrap: wrap; gap: var(--g-s-1) var(--g-s-2); color: var(--g-text-1); font-weight: 500; }
.method-time { white-space: nowrap; font-variant-numeric: tabular-nums; }
.selected .method-icon, .selected .method-time, .method-note > i { color: var(--g-accent); }
.faster { color: var(--g-success); padding-inline: var(--g-s-2); border-radius: var(--g-r-pill); background: var(--g-success-fill); }
.method-note, .command, .pair, .status { display: flex; gap: var(--g-s-2); align-items: center; }
.method-note, .command {
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised);
}
.method-note { margin-block: var(--g-s-3); align-items: flex-start; }
.method-note p { margin: 0; color: var(--g-text-1); }
.method-note p + p { margin-top: var(--g-s-1); color: var(--g-text-2); }
.native { margin-bottom: var(--g-s-3); }
.command { padding-block: var(--g-s-2); justify-content: space-between; }
.command code { font: 12px/1.5 var(--g-font-mono); overflow-wrap: anywhere; user-select: all; }
.status, .pair { flex-wrap: wrap; }
.status > span { flex: 1 1 160px; overflow-wrap: anywhere; }
.pair > :first-child { flex: 1 1 205px; }
.ready { color: var(--g-success); }
.problem { color: var(--g-error); }
@media (max-width: 510px) {
  .method { grid-template-columns: auto auto minmax(0, 1fr); row-gap: 0; }
  .method-time { grid-column: 3; }
}
</style>
