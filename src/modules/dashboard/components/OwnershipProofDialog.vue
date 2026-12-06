<template>
  <BaseDialog
    is-open
    :title="t('settings.ownership.title')"
    :title-lines="2"
    :subtitle="walletName"
    :min-height="0"
    icon="mdi-shield-key-outline"
    @close="close"
  >
    <v-card-text class="proof-body pt-3 px-3">
      <div v-if="credential" role="status">
        <h3 class="proof-success">
          <v-icon size="20" color="var(--g-accent)" aria-hidden="true">mdi-check-circle-outline</v-icon>
          {{ t('settings.ownership.success') }}
        </h3>
        <p class="t-body mb-4">{{ t('settings.ownership.match') }}</p>
        <p class="t-caption mb-1">{{ t('settings.ownership.credential') }}</p>
        <code class="proof-hash">{{ credential }}</code>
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
        <p class="t-body mb-3">{{ t('settings.ownership.scope') }}</p>
        <div class="proof-info t-body mb-5">
          <v-icon aria-hidden="true" size="20" color="var(--g-accent)">mdi-download-outline</v-icon>
          <div>
            <p class="mb-1">{{ t('settings.ownership.download') }}</p>
            <p class="t-caption mb-0">{{ t('settings.ownership.privacy') }}</p>
          </div>
        </div>
        <form v-if="twoFactor !== null" id="ownership-auth" autocomplete="off" @submit.prevent="prove">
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
      <div class="proof-actions mt-5">
        <GButton v-if="credential" tier="primary" @click="close">{{ t('common.done') }}</GButton>
        <template v-else>
          <GButton tier="secondary" @click="close">{{ t('common.cancel') }}</GButton>
          <GButton v-if="!running" tier="primary" type="submit" form="ownership-auth" :disabled="!canSubmit">
            {{ t('settings.ownership.run') }}
          </GButton>
        </template>
      </div>
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { OWNERSHIP_PORT, type OwnershipReply, type OwnershipRequest, type OwnershipStage } from '@/chains/cardano/ownership/protocol';
import { getDb } from '@/db/wallet-db';
import type { Wallet } from '@/models/types';
import { evaluateWalletPrf, type PrfWalletRef } from '@/shared/utils/passkeyPrf';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';

const props = defineProps<{ walletId: number; secretsId: number; walletName: string; prf?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useTranslation();
const twoFactor = ref<boolean | null>(null);
const passKey = shallowRef<PrfWalletRef>();
const hasSpendingPassword = ref(false);
const needsPassword = computed(() => !props.prf || hasSpendingPassword.value || twoFactor.value === true);
const password = ref('');
const code = ref('');
const running = ref(false);
const stage = ref<OwnershipStage | 'passKey'>('init');
const fraction = ref(0);
const showProgress = computed(() => stage.value === 'prove' && fraction.value > 0);
const credential = ref('');
const error = ref('');
const canSubmit = computed(() => !running.value && !credential.value && twoFactor.value !== null &&
  (!props.prf || !!passKey.value) && (!needsPassword.value || !!password.value) &&
  (!twoFactor.value || /^\d{6}$/.test(code.value)));
let port: chrome.runtime.Port | undefined;
let prompt: AbortController | undefined;

// This read controls only the prompt. The background verifies the current policy independently.
onMounted(async () => {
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
});

function clearInputs(): void {
  password.value = '';
  code.value = '';
}

function stop(): void {
  prompt?.abort();
  prompt = undefined;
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
  stage.value = props.prf ? 'passKey' : 'init';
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
      running.value = false;
      error.value = 'failed';
    });
    current.onMessage.addListener((reply: OwnershipReply) => {
      if (port !== current) return;
      if (reply.type === 'progress') {
        stage.value = reply.stage;
        fraction.value = Math.max(0, Math.min(1, reply.fraction));
        return;
      }
      stop();
      if (reply.type !== 'result') error.value = 'failed';
      else if (reply.ok === false) error.value = reply.error;
      else if (reply.ok === true && /^[a-f0-9]{56}$/.test(reply.credential)) credential.value = reply.credential;
      else error.value = 'failed';
    });
    const auth = passKeyPrf
      ? { passKeyPrf, ...(needsPassword.value ? { password: password.value } : {}) }
      : { password: password.value };
    current.postMessage({
      type: 'prove',
      walletId: props.walletId,
      ...auth,
      ...(twoFactor.value ? { code: code.value } : {}),
    } satisfies OwnershipRequest);
  } catch {
    stop();
    error.value = 'unavailable';
  } finally {
    result?.fill(0);
    passKeyPrf?.fill(0);
    clearInputs();
  }
}
</script>

<style scoped>
.proof-body { text-align: left; color: var(--g-text-1); }
.proof-info, .proof-success, .proof-actions { display: flex; gap: var(--g-s-2); }
.proof-info { align-items: flex-start; padding: var(--g-s-3); border-radius: var(--g-r-control); background: var(--g-raised); }
.proof-success { align-items: center; margin-bottom: var(--g-s-2); }
.proof-actions { justify-content: flex-end; flex-wrap: wrap; }
.proof-hash { overflow-wrap: anywhere; user-select: all; }
.proof-error { color: var(--g-error); }
</style>
