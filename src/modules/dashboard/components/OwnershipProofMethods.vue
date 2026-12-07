<template>
  <fieldset class="methods">
    <legend v-if="NATIVE_OWNERSHIP_ENABLED" class="t-body">
      {{ t('settings.ownership.method.title') }}
      <InfoTooltip
        :label="t('settings.ownership.method.timingLabel')"
        :text="t('settings.ownership.method.timing', { hardware: benchmark.hardware })"
        open-on-tap
      />
    </legend>
    <label class="method" :class="{ selected: modelValue === 'browser', single: !NATIVE_OWNERSHIP_ENABLED }">
      <input
        type="radio"
        name="ownership-method"
        value="browser"
        :disabled="!NATIVE_OWNERSHIP_ENABLED"
        :checked="modelValue === 'browser'"
        @change="emit('update:modelValue', 'browser')"
      />
      <v-icon class="method-icon" size="19" aria-hidden="true">mdi-web</v-icon>
      <span class="method-name t-body">{{ t('settings.ownership.method.browser') }}</span>
      <span class="t-body-sm method-time g-num">{{ estimate('browser') }}</span>
    </label>

    <div v-if="modelValue === 'browser'" class="browser">
      <p class="t-body-sm mb-1">{{ t('settings.ownership.download') }}</p>
      <p class="t-body-sm mb-2">{{ t('settings.ownership.privacy') }}</p>
      <details class="download-info">
        <summary class="t-body-sm">
          <v-icon size="17" aria-hidden="true">mdi-information-outline</v-icon>
          {{ t('settings.ownership.method.what') }}
          <v-icon class="arrow" size="18" aria-hidden="true">mdi-chevron-down</v-icon>
        </summary>
        <div class="explanation">
          <p class="t-body-sm">{{ t('settings.ownership.method.data') }}</p>
          <p class="t-body-sm">{{ t('settings.ownership.method.source', { domain }) }}</p>
          <p class="t-body-sm">{{ t('settings.ownership.method.integrity') }}</p>
          <p class="t-body-sm">{{ t('settings.ownership.method.network') }}</p>
          <GButton type="button" compact tier="tertiary" class="download-guide" @click="guide">
            {{ t('settings.ownership.method.guide') }}
            <v-icon end size="16" aria-hidden="true">mdi-arrow-right</v-icon>
          </GButton>
        </div>
      </details>
    </div>

    <button
      v-if="NATIVE_OWNERSHIP_ENABLED"
      type="button"
      class="advanced-toggle"
      :aria-expanded="advanced"
      :aria-controls="advanced ? 'ownership-advanced' : undefined"
      @click="toggleAdvanced"
    >
      <v-icon size="18" aria-hidden="true">mdi-tune-variant</v-icon>
      <span class="t-body">{{ t('settings.ownership.method.advanced') }}</span>
      <span class="t-caption">{{ t('settings.ownership.method.desktop') }}</span>
      <v-icon class="arrow" size="19" aria-hidden="true">mdi-chevron-down</v-icon>
    </button>
    <div v-if="NATIVE_OWNERSHIP_ENABLED && advanced" id="ownership-advanced">
      <p class="t-body-sm mb-2" role="status">
        {{ t('settings.ownership.method.platform.' + platform) }}
      </p>
      <div class="methods-list">
        <div
          v-for="option in options"
          :key="option.id"
          class="method"
          :class="{ selected: modelValue === option.id, unsupported: !platformAllowed }"
        >
          <input
            :id="'ownership-' + option.id"
            type="radio"
            name="ownership-method"
            :value="option.id"
            :checked="modelValue === option.id"
            :disabled="!platformAllowed"
            @change="emit('update:modelValue', option.id)"
          />
          <v-icon class="method-icon" size="19" aria-hidden="true">{{ option.icon }}</v-icon>
          <span class="method-name t-body">
            <label :for="'ownership-' + option.id">{{ t('settings.ownership.method.' + option.id) }}</label>
            <InfoTooltip
              v-if="option.id === 'cuda'"
              :label="t('settings.ownership.method.gpuLabel')"
              :text="t('settings.ownership.method.gpu')"
              open-on-tap
            />
            <span v-if="faster === option.id" class="t-caption faster">
              {{ t('settings.ownership.method.faster') }}
            </span>
          </span>
          <span class="t-body-sm method-time g-num">{{ estimate(option.id) }}</span>
        </div>
      </div>
    </div>
  </fieldset>

  <div v-if="NATIVE_OWNERSHIP_ENABLED && modelValue !== 'browser' && advanced" class="native">
    <div v-if="showAvailability" class="desktop-availability" role="status">
      <h4 class="t-body">{{ t(installerMatches ? 'settings.ownership.method.availability' : 'settings.ownership.method.setup') }}</h4>
      <p class="t-body-sm mt-1 mb-0">
        {{ t(installerMatches ? 'settings.ownership.method.install' : 'settings.ownership.guide.idMismatch') }}
      </p>
      <a
        v-if="installerMatches && platform === 'supported'"
        class="setup-release t-body-sm"
        :href="GERO_PROVER_RELEASE_URL"
        target="_blank"
        rel="noopener noreferrer"
        referrerpolicy="no-referrer"
      >
        {{ t('settings.ownership.guide.prover') }}
        <v-icon size="15" aria-hidden="true">mdi-open-in-new</v-icon>
      </a>
    </div>
    <div v-else-if="pairing" class="pair-steps">
      <h4 class="t-body">{{ t('settings.ownership.method.setup') }}</h4>
      <p id="pair-help" class="t-body-sm mt-1 mb-0">
        <span v-if="!installerMatches && !problem">{{ t('settings.ownership.guide.idMismatch') }} </span>
        {{ t('settings.ownership.method.findCode') }}
      </p>
    </div>
    <div class="method-note">
      <v-icon aria-hidden="true" size="19">mdi-key-outline</v-icon>
      <div>
        <p class="t-body-sm">{{ t('settings.ownership.method.disclosure') }}</p>
        <p class="t-caption">{{ t('settings.ownership.method.trust') }}</p>
      </div>
    </div>
    <div v-if="busy === 'check' || platform === 'checking'" class="status t-body-sm" role="status">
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
      <label v-if="usable && !busy" class="consent t-body-sm">
        <input
          type="checkbox"
          name="ownership-native-consent"
          :checked="consent"
          @change="confirmTrust"
        />
        {{ t('settings.ownership.method.consent') }}
      </label>
    </template>
    <template v-else-if="platformAllowed">
      <div class="setup-actions">
        <GButton type="button" class="setup-guide" compact tier="tertiary" :disabled="!!busy" @click="guide">
          <v-icon start size="16" aria-hidden="true">mdi-book-open-page-variant-outline</v-icon>
          {{ t('settings.ownership.method.guide') }}
        </GButton>
        <GButton v-if="!pairing" type="button" class="setup-pair" tier="secondary" compact @click="pairing = true">
          {{ t('settings.ownership.method.haveApp') }}
          <v-icon end size="16" aria-hidden="true">mdi-arrow-right</v-icon>
        </GButton>
        <GButton v-else type="button" compact tier="tertiary" class="pair-back" :disabled="!!busy" @click="backToSetup">
          {{ t('common.back') }}
        </GButton>
      </div>
      <template v-if="pairing">
        <form class="pair mt-2" autocomplete="off" @submit.prevent="pair">
          <v-text-field
            v-model="setupCode"
            autofocus
            aria-describedby="pair-help"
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
    </template>
    <p v-if="problem" role="alert" class="t-body-sm problem mt-2 mb-0">
      {{ t('settings.ownership.' + (!installerMatches && pairing && problem === 'error.nativeUnavailable'
        ? 'guide.idMismatch' : problem)) }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { hexToBytes } from '@noble/hashes/utils.js';
import { OWNERSHIP_ASSET_BASE } from '@/chains/cardano/ownership/assetInventory';
import { NATIVE_OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import { GERO_PROVER_RELEASE_URL } from '@/chains/cardano/ownership/release';
import { CHROME_WEB_STORE_EXTENSION_ID } from '@/config/storeLinks';
import type { NativeStatus } from '@/chains/cardano/ownership/nativeClient';
import type { OwnershipMethod } from '@/chains/cardano/ownership/protocol';
import GButton from '@/shared/components/GButton/GButton.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

const props = defineProps<{ modelValue: OwnershipMethod }>();
// `pairing` names the one pairing the user consented to. The worker refuses
// the proof if another tab forgot or replaced it in the meantime.
const emit = defineEmits<{ 'update:modelValue': [method: OwnershipMethod]; ready: [ready: boolean, pairing?: string]; guide: [] }>();
const { t } = useTranslation();
// Only the public installer is ID-specific. A developer can still pair a host
// registered for this extension, subject to the normal permission and handshake.
const installerMatches = globalThis.chrome?.runtime?.id === CHROME_WEB_STORE_EXTENSION_ID;
const domain = new URL(OWNERSHIP_ASSET_BASE).hostname;
const advanced = ref(NATIVE_OWNERSHIP_ENABLED && props.modelValue !== 'browser');
const loadNativeClient = NATIVE_OWNERSHIP_ENABLED ? () => import('@/chains/cardano/ownership/nativeClient') : undefined;
const platform = ref<'checking' | 'supported' | 'unsupported' | 'unknown'>('checking');
const platformAllowed = computed(() => platform.value === 'supported' || platform.value === 'unknown');
const consent = ref(false);
const pairing = ref(false);
const options = [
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

const status = ref<NativeStatus>();
const busy = ref<'check' | 'pair' | 'forget'>();
const showAvailability = computed(() => advanced.value && props.modelValue !== 'browser'
  && platformAllowed.value && !status.value?.paired && !pairing.value && busy.value !== 'check');
defineExpose({ showAvailability });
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
  pairing.value = false;
  consent.value = false;
  setupCode.value = '';
  problem.value = '';
}

async function inspectPlatform(): Promise<void> {
  try {
    const info = await chrome.runtime.getPlatformInfo();
    platform.value = info.os === 'win' && info.arch === 'x86-64' ? 'supported' : 'unsupported';
  } catch {
    // Older browsers may not identify the platform. The app must still prove
    // its identity and report a usable device before authentication is shown.
    platform.value = 'unknown';
  }
}

function toggleAdvanced(): void {
  advanced.value = !advanced.value;
  if (advanced.value) {
    if (platform.value === 'checking') void inspectPlatform();
  } else if (props.modelValue !== 'browser') {
    cancel();
    emit('ready', false);
    emit('update:modelValue', 'browser');
  }
}

function backToSetup(): void {
  setupCode.value = '';
  pairing.value = false;
  problem.value = '';
}

function guide(): void {
  backToSetup();
  emit('guide');
}

function confirmTrust(event: Event): void {
  const pairing = status.value?.pairing;
  const box = event.target as HTMLInputElement;
  consent.value = box.checked && usable.value && !busy.value && !!pairing;
  // Never leave the box ticked for a consent that was not taken.
  box.checked = consent.value;
  emit('ready', consent.value, consent.value ? pairing : undefined);
}

// Only a native selection can check the app. Only a click on Pair or Retry
// can prompt the browser for permission to talk to installed applications.
async function operate(action: NonNullable<typeof busy.value>, askPermission = false): Promise<void> {
  if (!loadNativeClient || busy.value || !advanced.value || !platformAllowed.value || props.modelValue === 'browser') return;
  const secret = action === 'pair' ? hexToBytes(setupCode.value.trim()) : undefined;
  setupCode.value = '';
  const controller = new AbortController();
  const { signal } = controller;
  pending = controller;
  const wipe = () => secret?.fill(0);
  signal.addEventListener('abort', wipe, { once: true });
  busy.value = action;
  consent.value = false;
  problem.value = '';
  emit('ready', false);
  try {
    if (askPermission) {
      // Request directly in the click/submit handler so Chrome still sees the
      // user gesture. The native module can load after the permission prompt.
      let allowed = false;
      try {
        allowed = await chrome.permissions.request({ permissions: ['nativeMessaging'] });
      } catch { /* The permission may be unavailable or blocked by policy. */ }
      if (signal.aborted) return;
      if (!allowed) {
        problem.value = 'error.nativeUnavailable';
        return;
      }
    }
    const { forgetNative, pairNative, getNativeStatus } = await loadNativeClient();
    if (signal.aborted) return;
    if (action === 'forget') {
      await forgetNative();
      if (!signal.aborted) status.value = undefined;
    } else {
      const next = secret ? await pairNative(secret, signal) : await getNativeStatus(signal);
      if (signal.aborted) return;
      status.value = next;
      if (next.paired) pairing.value = false;
      if (secret && !next.paired) problem.value = 'method.pairError';
    }
  } catch (cause) {
    if (signal.aborted) return;
    if (action !== 'forget') status.value = undefined;
    if (cause instanceof Error && (cause.message === 'nativeUnavailable' || cause.message === 'timeout')) {
      problem.value = 'error.' + cause.message;
    } else {
      problem.value = action === 'forget' ? 'method.forgetError' : action === 'pair' ? 'method.pairError' : 'method.checkError';
    }
  } finally {
    wipe();
    signal.removeEventListener('abort', wipe);
    if (!signal.aborted) {
      pending = undefined;
      busy.value = undefined;
    }
  }
}

function check(retry = false): void { void operate('check', retry); }
function pair(): void { if (pairing.value && validCode.value) void operate('pair', true); }
function forget(): void { void operate('forget'); }

if (advanced.value) void inspectPlatform();
watch([() => props.modelValue, platform], ([method]) => {
  cancel();
  if (method !== 'browser' && platformAllowed.value) check();
}, { immediate: true });
watch(() => props.modelValue, method => {
  if (method === 'browser') advanced.value = false;
});
onBeforeUnmount(cancel);
</script>

<style scoped>
.methods { border: 0; min-width: 0; margin: 0 0 var(--g-s-3); padding: 0; }
.methods legend, .native h4 { font-weight: 600; color: var(--g-text-1); }
.methods legend { display: flex; align-items: center; gap: var(--g-s-2); margin-bottom: var(--g-s-2); }
.browser { margin-block: var(--g-s-2); }
.download-info { background: var(--g-raised); border-radius: var(--g-r-control); }
.download-info summary, .advanced-toggle {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-height: 40px;
  text-align: start;
  cursor: pointer;
}
.download-info summary { padding: var(--g-s-2) var(--g-s-3); color: var(--g-accent); }
.download-info summary::-webkit-details-marker { display: none; }
.arrow { margin-inline-start: auto; }
.download-info[open] .arrow, .advanced-toggle[aria-expanded="true"] .arrow { transform: rotate(180deg); }
.explanation { padding: 0 var(--g-s-3) var(--g-s-2); overflow-wrap: anywhere; }
.explanation p { margin-bottom: var(--g-s-2); }
.advanced-toggle {
  width: 100%;
  appearance: none;
  font: inherit;
  background: transparent;
  border: 0;
  color: var(--g-text-2);
  padding: var(--g-s-2) 0;
  margin-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
}
.advanced-toggle .t-body { color: var(--g-text-1); font-weight: 500; }
.advanced-toggle .t-caption { color: var(--g-text-2); }
.advanced-toggle:hover, .advanced-toggle[aria-expanded="true"] { color: var(--g-accent); }
.download-info summary:focus-visible, .consent:has(input:focus-visible) { outline: 2px solid var(--g-accent); outline-offset: 2px; }
.methods-list { display: grid; gap: var(--g-s-1); }
.method {
  position: relative;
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
.method:not(.unsupported):hover { background: var(--g-raised); }
.method.single { cursor: default; grid-template-columns: auto minmax(0, 1fr) auto; }
.method.single input { display: none; }
.unsupported { cursor: not-allowed; }
.unsupported .method-name, .unsupported .method-time { color: var(--g-text-3); }
.method.selected {
  background: color-mix(in srgb, var(--g-accent) 8%, transparent);
  border-color: var(--g-accent);
}
.method:has(input:focus-visible) { outline: 2px solid var(--g-accent); outline-offset: 2px; }
.method input:focus-visible, .consent input:focus-visible { outline: 0; }
.method input, .consent input { appearance: auto; width: 16px; height: 16px; accent-color: var(--g-accent); }
.methods-list .method input { position: relative; z-index: 1; }
.method-name { display: flex; align-items: center; flex-wrap: wrap; gap: var(--g-s-1) var(--g-s-2); color: var(--g-text-1); font-weight: 500; }
/* The label covers its row. The adjacent help button stays independently clickable. */
.method-name label { cursor: inherit; }
.method-name label::after { content: ''; position: absolute; inset: 0; }
.method-name :deep(.info-tooltip__trigger) { position: relative; }
.method-time { white-space: nowrap; font-variant-numeric: tabular-nums; }
.selected .method-icon, .selected .method-time, .method-note > i { color: var(--g-accent); }
.faster { color: var(--g-success); padding-inline: var(--g-s-2); border-radius: var(--g-r-pill); background: var(--g-success-fill); }
.method-note, .setup-actions, .pair, .status { display: flex; gap: var(--g-s-2); align-items: center; }
.method-note {
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  background: var(--g-raised);
}
.method-note { margin-block: var(--g-s-3); align-items: flex-start; }
.method-note p { margin: 0; color: var(--g-text-1); }
.method-note p + p { margin-top: var(--g-s-1); color: var(--g-text-2); }
.native { margin-bottom: var(--g-s-3); }
.pair-steps, .desktop-availability { overflow-wrap: anywhere; }
.desktop-availability { margin-bottom: var(--g-s-3); }
.setup-release {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  padding-block: var(--g-s-1);
  color: var(--g-accent);
  text-underline-offset: 3px;
}
.setup-release:focus-visible { outline: 2px solid var(--g-accent); outline-offset: 2px; }
.status, .pair, .setup-actions { flex-wrap: wrap; }
.setup-actions { justify-content: space-between; }
.consent {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  cursor: pointer;
  padding-block: var(--g-s-2);
  color: var(--g-text-1);
}
.consent input { flex: none; margin-top: 2px; }
.status > span { flex: 1 1 160px; overflow-wrap: anywhere; }
.pair > :first-child { flex: 1 1 205px; }
.ready { color: var(--g-success); }
.problem { color: var(--g-error); }
@media (max-width: 420px) {
  .method:not(.single) { grid-template-columns: auto minmax(0, 1fr) auto; padding-inline: var(--g-s-2); min-height: 40px; }
  .method:not(.single) .method-icon { display: none; }
  .method-note { padding: var(--g-s-2); margin-block: var(--g-s-2); }
}
@media (max-width: 340px) {
  .method:not(.single) { grid-template-columns: auto minmax(0, 1fr); row-gap: 0; }
  .method:not(.single) .method-time { grid-column: 2; }
}
</style>
