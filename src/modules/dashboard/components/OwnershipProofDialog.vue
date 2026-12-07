<template>
  <BaseDialog
    is-open
    :title="t('settings.ownership.title')"
    :title-lines="2"
    :subtitle="walletName"
    :min-height="0"
    height="min(960px, calc(100dvh - 48px))"
    icon="mdi-shield-key-outline"
    @close="close"
  >
    <v-card-text class="proof-body pt-2 pt-sm-3 px-1 px-sm-5 pb-0 pb-sm-5">
      <section v-if="intro" class="proof-intro">
        <h3 class="t-body">{{ t('settings.ownership.intro.title') }}</h3>
        <p class="t-body mt-1">{{ t('settings.ownership.intro.description') }}</p>
        <ul class="proof-facts">
          <li v-for="item in facts" :key="item.key" class="t-body-sm">
            <v-icon size="19" aria-hidden="true">{{ item.icon }}</v-icon>
            {{ t('settings.ownership.intro.' + item.key) }}
          </li>
        </ul>
        <p class="t-body-sm mb-2">{{ t('settings.ownership.intro.limit') }}</p>
        <GButton compact tier="tertiary" class="proof-guide-open" @click="guide = true">
          <v-icon start size="17" aria-hidden="true">mdi-book-open-page-variant-outline</v-icon>
          {{ t('settings.ownership.guide.why') }}
        </GButton>
        <div class="proof-actions mt-5">
          <GButton tier="secondary" @click="close">{{ t('settings.ownership.intro.later') }}</GButton>
          <GButton tier="primary" class="proof-explore" @click="explore">
            {{ t(NATIVE_OWNERSHIP_ENABLED ? 'settings.ownership.intro.explore' : 'common.continue') }}
          </GButton>
        </div>
      </section>
      <section v-else-if="preparing" class="proof-preparing" role="status" aria-live="polite">
        <h3>{{ t('settings.ownership.files.' + phase) }}</h3>
        <v-progress-linear
          class="my-4" height="6" color="var(--g-accent)" rounded
          :aria-label="t('settings.ownership.files.' + phase)"
          :indeterminate="!total" :model-value="total ? completed / total * 100 : 0"
        />
        <p v-if="total" class="t-body-sm g-num">{{ t('settings.ownership.files.progress', {
          done: Math.floor(completed / 1e6), total: Math.floor(total / 1e6),
        }) }}</p>
        <p class="t-body-sm mt-2">{{ t('settings.ownership.files.wait') }}</p>
        <div class="proof-actions mt-5">
          <GButton class="proof-cancel-download" @click="cancelDownload">{{ t('common.cancel') }}</GButton>
        </div>
      </section>
      <template v-else>
        <div v-if="running || credential" class="proof-method t-body-sm">
          <span>{{ t('settings.ownership.method.' + method) }}</span>
          <time v-if="elapsed > 0" class="g-num" :datetime="'PT' + elapsed + 'S'">
            {{ t('midnight.send.provingElapsed', { n: elapsed }) }}
          </time>
        </div>
        <div v-if="credential" role="status">
          <h3 class="proof-success">
            <v-icon size="20" color="var(--g-accent)" aria-hidden="true">mdi-check-circle-outline</v-icon>
            {{ t('settings.ownership.success') }}
          </h3>
          <p class="t-body mb-2">{{ t('settings.ownership.match') }}</p>
          <p class="t-body-sm mb-3">{{ t('settings.ownership.afterCheck') }}</p>
          <details class="proof-result">
            <summary class="t-body-sm">{{ t('settings.ownership.credential') }}</summary>
            <p class="t-body-sm mb-1">{{ t('settings.ownership.hashHelp') }}</p>
            <code class="proof-hash">{{ credential }}</code>
          </details>
        </div>
        <div v-else-if="running" role="status" aria-live="polite">
          <h3>{{ t('settings.ownership.stage.' + stage) }}</h3>
          <v-progress-linear
            class="my-4"
            color="var(--g-accent)"
            :aria-label="t('settings.ownership.stage.' + stage)"
            :indeterminate="!showProgress"
            :model-value="fraction * 100"
            rounded
            height="6"
          />
          <p class="t-body mb-0">{{ t('settings.ownership.wait') }}</p>
        </div>
        <template v-else>
          <div v-if="prepared && method === 'browser'" class="proof-prepared mb-4">
            <h3 class="t-body">
              <v-icon size="19" color="var(--g-accent)" aria-hidden="true">mdi-check-circle-outline</v-icon>
              {{ t('settings.ownership.files.ready') }}
            </h3>
            <p class="t-body-sm mt-1">{{ t('settings.ownership.files.local') }}</p>
            <GButton compact class="proof-change" tier="tertiary" @click="changeMethod">
              {{ t(NATIVE_OWNERSHIP_ENABLED ? 'settings.ownership.files.change' : 'settings.ownership.files.back') }}
            </GButton>
          </div>
          <OwnershipProofMethods
            v-else-if="twoFactor !== null"
            ref="methods"
            :model-value="method"
            @update:model-value="choose"
            @ready="setReady"
            @guide="showGuide"
          />
          <div v-if="method === 'browser' && !prepared && (diskData || removed)" class="proof-cache mt-3">
            <p role="status" class="t-body-sm">{{ t('settings.ownership.files.' + (removed ? 'removed' : cached ? 'saved' : 'partial')) }}</p>
            <GButton v-if="diskData" compact tier="tertiary" class="proof-clear" :loading="clearing" @click="removeData">
              {{ t('settings.ownership.files.remove') }}
            </GButton>
          </div>
          <form v-if="twoFactor !== null && methodReady" id="ownership-auth" autocomplete="off" @submit.prevent="prove">
            <p v-if="prf" class="t-body d-flex align-center ga-2 mb-3">
              <v-icon aria-hidden="true" size="20" color="var(--g-accent)">mdi-fingerprint</v-icon>
              {{ t('settings.ownership.passKey') }}
            </p>
            <v-text-field
              v-if="needsPassword"
              v-model="password"
              :label="t('security.spendingPassword')"
              type="password"
              autocomplete="off"
              variant="outlined"
              density="compact"
              hide-details
            />
            <v-text-field
              v-if="twoFactor"
              v-model="code"
              :label="t('security.authenticatorCode')"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="6"
              class="mt-4"
              variant="outlined"
              density="compact"
              hide-details
            />
          </form>
          <p v-if="error" role="alert" class="t-body proof-error mt-3 mb-0">{{ t('settings.ownership.error.' + error) }}</p>
        </template>
        <div class="proof-actions mt-2 mt-sm-5">
          <GButton v-if="credential" tier="primary" @click="close">{{ t('common.done') }}</GButton>
          <template v-else>
            <GButton tier="secondary" @click="close">{{ t('common.cancel') }}</GButton>
            <GButton
              v-if="!running && method === 'browser' && !prepared && twoFactor !== null"
              class="proof-prepare" tier="primary" :disabled="clearing || inventoryBusy" @click="prepare"
            >
              <v-icon start size="17" aria-hidden="true">{{ cached ? 'mdi-check-decagram-outline' : 'mdi-download-outline' }}</v-icon>
              {{ t('settings.ownership.files.' + (cached ? 'verify' : 'download')) }}
            </GButton>
            <GButton
              v-if="!running && method !== 'browser' && (!methodReady || error)"
              class="proof-use-browser"
              :tier="methods?.showAvailability ? 'primary' : 'tertiary'"
              @click="choose('browser')"
            >
              {{ t('settings.ownership.method.useBrowser') }}
            </GButton>
            <GButton v-if="!running && methodReady" tier="primary" type="submit" form="ownership-auth" :disabled="!canSubmit">
              {{ t('settings.ownership.run') }}
            </GButton>
          </template>
        </div>
      </template>
    </v-card-text>
  </BaseDialog>
  <OwnershipGuide
    v-if="guide"
    :initial-section="intro ? 'why' : method === 'browser' ? 'data' : 'native'"
    @close="guide = false"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { useIntervalFn } from '@vueuse/core';
import { nativeRelay } from '@/chains/cardano/ownership/nativeRelay';
import { NATIVE_OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import {
  OWNERSHIP_PORT, type OwnershipMethod, type OwnershipReply, type OwnershipRelayRequest, type OwnershipRequest, type OwnershipStage,
} from '@/chains/cardano/ownership/protocol';
import { getDb } from '@/db/wallet-db';
import type { Wallet } from '@/models/types';
import { evaluateWalletPrf, type PrfWalletRef } from '@/shared/utils/passkeyPrf';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import OwnershipProofMethods from './OwnershipProofMethods.vue';
import OwnershipGuide from './OwnershipGuide.vue';
import { clearOwnershipAssets, hasOwnershipAssets, prepareOwnershipAssets } from '@/chains/cardano/ownership/prepare';

const props = defineProps<{ walletId: number; secretsId: number; walletName: string; prf?: boolean }>();
const emit = defineEmits<{ close: []; verified: [] }>();
const { t } = useTranslation();
const intro = ref(true);
const guide = ref(false);
const facts = [
  { key: 'local', icon: 'mdi-laptop' },
  { key: 'words', icon: 'mdi-shield-lock-outline' },
  { key: 'fees', icon: 'mdi-wallet-outline' },
];
const preparing = ref(false);
const prepared = ref(false);
const phase = ref<'checking' | 'downloading'>('checking');
const completed = ref(0);
const total = ref(0);
const cached = ref(false);
const diskData = ref(false);
const inventoryBusy = ref(false);
const clearing = ref(false);
const removed = ref(false);
let download: AbortController | undefined;
let inventoryRevision = 0;
const twoFactor = ref<boolean | null>(null);
const passKey = shallowRef<PrfWalletRef>();
const hasSpendingPassword = ref(false);
const needsPassword = computed(() => !props.prf || hasSpendingPassword.value || twoFactor.value === true);
const password = ref('');
const code = ref('');
// Opening the dialog always starts in the browser, even on a paired device.
const method = ref<OwnershipMethod>('browser');
const methods = ref<InstanceType<typeof OwnershipProofMethods>>();
const nativeReady = ref(false);
// The pairing the user consented to. Sent with a native request so the worker
// can refuse a pairing forgotten or replaced from another tab.
const nativePairing = ref<string>();
const methodReady = computed(() => !intro.value && !preparing.value && !clearing.value
  && (method.value === 'browser' ? prepared.value : NATIVE_OWNERSHIP_ENABLED && nativeReady.value));
const running = ref(false);
const stage = ref<OwnershipStage | 'passKey'>('init');
const fraction = ref(0);
// The native helper reports stage changes only. A fixed percentage would
// appear stalled through the whole computation.
const showProgress = computed(() => stage.value === 'prove' && fraction.value > 0);
const elapsed = ref(0);
let started = 0;
function tick() { elapsed.value = Math.floor((performance.now() - started) / 1000); }
const timer = useIntervalFn(tick, 1000, { immediate: false });
const credential = ref('');
const error = ref('');
const canSubmit = computed(() => !running.value && !credential.value && methodReady.value && twoFactor.value !== null &&
  (!props.prf || !!passKey.value) && (!needsPassword.value || !!password.value) &&
  (!twoFactor.value || /^\d{6}$/.test(code.value)));
let port: chrome.runtime.Port | undefined;
let relay: ReturnType<typeof nativeRelay> | undefined;
let prompt: AbortController | undefined;

// This read controls only the prompt. The background verifies the current policy independently.
async function explore(): Promise<void> {
  intro.value = false;
  void inventory();
  try {
    const db = await getDb(props.secretsId);
    if (!db) throw new Error();
    if (props.prf) {
      // Use the parent credential, salt and transport hints for added accounts.
      // Only keep the public descriptor and the prompt requirements in UI state.
      const { getDb: getWalletsDb } = await import('@/db/gero-db');
      const group: Wallet = await (await getWalletsDb()).table('wallets').get(props.secretsId);
      if (group?.encryptionMethod !== 'prf' || !group.webAuthnCredentialId || group.id !== props.secretsId) throw new Error();
      passKey.value = { id: group.id, webAuthnCredentialId: group.webAuthnCredentialId, webAuthnTransports: group.webAuthnTransports };
      hasSpendingPassword.value = !!group.prfSpendingPassword;
    }
    const config = await db.table('config').where({ key: 'twoFactorEnabled' }).first();
    twoFactor.value = config?.value === true;
  } catch {
    error.value = 'unavailable';
  }
}

async function inventory(): Promise<void> {
  const revision = ++inventoryRevision;
  inventoryBusy.value = true;
  try {
    const complete = await hasOwnershipAssets();
    const any = complete || await hasOwnershipAssets(true);
    if (revision !== inventoryRevision) return;
    cached.value = complete;
    diskData.value = any;
  } catch {
    if (revision === inventoryRevision) cached.value = diskData.value = false;
  } finally {
    if (revision === inventoryRevision) inventoryBusy.value = false;
  }
}

function cancelDownload(): void {
  download?.abort();
  download = undefined;
  preparing.value = false;
  void inventory();
}

async function prepare(): Promise<void> {
  if (preparing.value || clearing.value || inventoryBusy.value || method.value !== 'browser' || intro.value || running.value) return;
  clearInputs();
  const controller = new AbortController();
  download = controller;
  preparing.value = true;
  prepared.value = removed.value = false;
  phase.value = 'checking';
  completed.value = total.value = 0;
  error.value = '';
  try {
    await prepareOwnershipAssets({
      signal: controller.signal,
      allowDownload: !cached.value,
      onProgress(update) {
        if (controller.signal.aborted) return;
        phase.value = update.phase;
        completed.value = update.completed;
        total.value = update.total;
      },
    });
    if (controller.signal.aborted) return;
    prepared.value = cached.value = diskData.value = true;
  } catch (cause) {
    if (controller.signal.aborted) return;
    const name = (cause as { name?: string })?.name;
    error.value = name === 'BusyError' ? 'downloadBusy'
      : name === 'NotSupportedError' ? 'browserSupport'
      : name === 'QuotaExceededError' ? 'space' : name === 'DataError' ? 'missingData' : 'download';
    void inventory();
  } finally {
    if (download === controller) {
      download = undefined;
      preparing.value = false;
    }
  }
}

async function removeData(): Promise<void> {
  if (!diskData.value || preparing.value || running.value || clearing.value) return;
  clearing.value = true;
  error.value = '';
  try {
    await clearOwnershipAssets();
    cached.value = diskData.value = prepared.value = false;
    removed.value = true;
  } catch {
    error.value = 'remove';
  } finally {
    clearing.value = false;
  }
}

function changeMethod(): void {
  clearInputs();
  error.value = '';
  prepared.value = false;
  void inventory();
}

function showGuide(): void {
  clearInputs();
  guide.value = true;
}

function clearInputs(): void {
  password.value = '';
  code.value = '';
}

function choose(next: OwnershipMethod): void {
  if (running.value || next === method.value || (!NATIVE_OWNERSHIP_ENABLED && next !== 'browser')) return;
  clearInputs();
  error.value = '';
  nativeReady.value = false;
  nativePairing.value = undefined;
  prepared.value = false;
  method.value = next;
}

function setReady(ready: boolean, pairing?: string): void {
  nativeReady.value = ready && !!pairing;
  nativePairing.value = nativeReady.value ? pairing : undefined;
  if (!nativeReady.value) clearInputs();
}

function stop(): void {
  download?.abort();
  download = undefined;
  inventoryRevision++;
  timer.pause();
  prompt?.abort();
  prompt = undefined;
  relay?.close();
  relay = undefined;
  const current = port;
  port = undefined;
  running.value = false;
  clearInputs();
  current?.disconnect();
}

function close(): void {
  stop();
  emit('close');
}

onBeforeUnmount(stop);

async function prove(): Promise<void> {
  if (!canSubmit.value) return;
  error.value = '';
  running.value = true;
  nativeReady.value = false;
  // Consent is spent on this one request.
  const pairing = nativePairing.value;
  nativePairing.value = undefined;
  stage.value = props.prf ? 'passKey' : 'init';
  elapsed.value = 0;
  fraction.value = 0;
  let result: Uint8Array | undefined;
  let passKeyPrf: number[] | undefined;
  try {
    if (props.prf) {
      const controller = new AbortController();
      prompt = controller;
      try {
        result = new Uint8Array(await evaluateWalletPrf(passKey.value!, controller.signal));
        if (controller.signal.aborted) return;
        if (result.length !== 32) throw new Error();
        passKeyPrf = Array.from(result);
      } catch {
        if (!controller.signal.aborted) {
          stop();
          error.value = 'passKey';
        }
        return;
      } finally {
        if (prompt === controller) prompt = undefined;
      }
      stage.value = 'init';
    }
    const current = chrome.runtime.connect({ name: OWNERSHIP_PORT });
    port = current;
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      port = undefined;
      stop();
      error.value = method.value === 'browser' ? 'failed' : 'nativeFailed';
    });
    current.onMessage.addListener((reply: OwnershipReply | OwnershipRelayRequest | { type: 'native-ping' }) => {
      if (port !== current) return;
      if (NATIVE_OWNERSHIP_ENABLED && method.value !== 'browser') {
        if (reply.type === 'native-ping') return;
        if (reply.type === 'native-exchange') {
          relay ??= nativeRelay(current, method.value, pairing ?? '');
          void relay.forward(reply.packet);
          return;
        }
      }
      if (reply.type === 'progress') {
        stage.value = reply.stage;
        fraction.value = Math.max(0, Math.min(1, reply.fraction));
        return;
      }
      tick();
      stop();
      if (reply.type !== 'result') error.value = 'failed';
      else if (reply.ok === false) {
        error.value = reply.error;
        if (method.value === 'browser' && reply.error === 'failed') {
          prepared.value = false;
          void inventory();
        }
      }
      else if (reply.ok === true && typeof reply.credential === 'string' && /^[a-f0-9]{56}$/.test(reply.credential)) {
        credential.value = reply.credential;
        emit('verified');
      } else error.value = 'failed';
    });
    const auth = passKeyPrf
      ? { passKeyPrf, ...(needsPassword.value ? { password: password.value } : {}) }
      : { password: password.value };
    started = performance.now();
    timer.resume();
    current.postMessage({
      type: 'prove',
      walletId: props.walletId,
      ...(method.value !== 'browser' && { method: method.value, pairing }),
      ...auth,
      ...(twoFactor.value ? { code: code.value } : {}),
    } satisfies OwnershipRequest);
  } catch {
    stop();
    error.value = method.value === 'browser' ? 'unavailable' : 'nativeUnavailable';
  } finally {
    result?.fill(0);
    passKeyPrf?.fill(0);
    clearInputs();
  }
}
</script>

<style scoped>
.proof-body { text-align: left; color: var(--g-text-1); }
.proof-facts, .proof-prepared { margin-block: var(--g-s-4); padding: var(--g-s-4); background: var(--g-raised); border-radius: var(--g-r-control); }
.proof-facts { display: grid; gap: var(--g-s-3); list-style: none; }
.proof-facts li { display: flex; gap: var(--g-s-3); align-items: center; }
.proof-facts .v-icon { color: var(--g-accent); }
.proof-intro h3, .proof-prepared h3 { font-weight: 600; }
.proof-cache { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); flex-wrap: wrap; }
.proof-cache p { margin: 0; }
.proof-success, .proof-actions { display: flex; gap: var(--g-s-2); }
.proof-method { display: flex; justify-content: space-between; gap: var(--g-s-2); margin-bottom: var(--g-s-2); }
.proof-method time { color: var(--g-accent); }
.proof-success { align-items: center; margin-bottom: var(--g-s-2); }
.proof-actions { justify-content: flex-end; flex-wrap: wrap; }
.proof-result summary { color: var(--g-accent); cursor: pointer; padding-block: var(--g-s-2); }
.proof-hash { overflow-wrap: anywhere; user-select: all; }
.proof-error { color: var(--g-error); }
</style>
