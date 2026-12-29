<template>
  <!-- "Prove for your phone": a Midnight setting, shown only here, in a Midnight wallet's proof
       server settings. What it switches is kept with the wallet's Cardano side, whose phone
       pairing the proving runs over, and this computer proves only while that wallet is the open
       one. The card says which wallet that is, and where to pair a phone when none is. -->
  <div v-if="shown" data-test="phone-proving">
    <div class="pp-head">
      <div class="pp-head-text">
        <h2 class="t-heading">{{ t('crossDevice.settings.serveProofs') }}</h2>
        <p class="t-body-sm pp-hint">{{ t('crossDevice.settings.serveProofsHint') }}</p>
      </div>
      <v-switch
        v-if="hasSwitch"
        :model-value="view?.serveProofs === true"
        :loading="saving"
        :disabled="saving"
        :aria-label="t('crossDevice.settings.serveProofs')"
        color="var(--g-accent)"
        inset
        hide-details
        class="pp-switch"
        data-test="phone-proving-switch"
        @update:model-value="change({ enabled: !!$event })"
      />
    </div>

    <GNote v-if="failed" icon="mdi-alert-circle-outline" role="status" class="pp-note">
      <div class="pp-failed">
        <span>{{ t('crossDevice.settings.serveProofsLoadFailed') }}</span>
        <GButton tier="tertiary" compact data-test="phone-proving-retry" @click="load()">{{ t('common.retry') }}</GButton>
      </div>
    </GNote>
    <GNote v-else-if="!view?.wallet" tone="info" icon="mdi-information-outline" role="status" class="pp-note">
      {{ t('crossDevice.settings.serveProofsNoWallet') }}
    </GNote>
    <GNote v-else-if="!paired" tone="info" icon="mdi-information-outline" role="status" class="pp-note">
      {{ t('crossDevice.settings.serveProofsPairFirst', { wallet: view.wallet.name }) }}
    </GNote>
    <template v-else>
      <p class="t-caption pp-where">{{ t('crossDevice.settings.serveProofsWhere', { wallet: view.wallet.name }) }}</p>
      <template v-if="view.serveProofs">
        <div
          v-for="device in view.devices"
          :key="device.deviceId"
          class="pp-device"
          data-test="phone-proving-device"
        >
          <v-icon size="20" class="pp-device-icon">{{ platformIcon(device.platform) }}</v-icon>
          <div class="pp-device-text">
            <div class="t-body-sm">{{ device.label || t('crossDevice.settings.unnamed') }}</div>
            <div class="t-caption">{{ t('crossDevice.settings.serveThisDevice') }}</div>
          </div>
          <v-switch
            :model-value="device.serveProofs"
            :loading="saving"
            :disabled="saving"
            :aria-label="t('crossDevice.settings.serveThisDevice')"
            color="var(--g-accent)"
            inset
            hide-details
            density="compact"
            class="pp-switch"
            @update:model-value="change({ deviceId: device.deviceId, enabled: !!$event })"
          />
        </div>
        <p class="t-caption pp-requirement">{{ t('crossDevice.settings.serveProofsRequirement') }}</p>
        <CommandBlock :command="dockerRunCommand" />
      </template>
    </template>

    <GNote v-if="saveFailed" icon="mdi-alert-circle-outline" role="alert" class="pp-note">
      {{ t('crossDevice.settings.serveProofsSaveFailed') }}
    </GNote>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { PROOF_SERVER_DOCKER_COMMAND as dockerRunCommand } from '@/chains/midnight/midnightConfig';
import type { PhoneProvingChange, PhoneProvingView } from '@/services/crossDevice/phoneProving';
import CommandBlock from '@/shared/components/CommandBlock.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';

const { t } = useTranslation();

type Reply = { data?: { success?: boolean; proving?: PhoneProvingView | null } };

/** What the worker last said. Null: not read yet, or the open wallet is not a Midnight one. */
const view = ref<PhoneProvingView | null>(null);
const failed = ref(false);
const saving = ref(false);
const saveFailed = ref(false);

/**
 * Held back by its own flag until the relay and the phone apps can use it: before that the switch
 * would promise what nothing does. And a phone is paired through Remote signing, so with that not
 * released there is nothing to offer either.
 */
const offered = computed(() => featureFlagsStore.isPhoneProvingEnabled() && featureFlagsStore.isCrossDeviceSigningEnabled());
const shown = computed(() => offered.value && (failed.value || view.value !== null));
/** A phone can be proven for: Remote signing is on for the Cardano wallet and a device is paired. */
const paired = computed(() => !!view.value?.remoteSigning && view.value.devices.length > 0);
/** Offered where it can do something, and wherever it is on, so it can always be turned off. */
const hasSwitch = computed(() => !failed.value && !!view.value?.wallet && (paired.value || view.value.serveProofs));

const platformIcon = (platform: string) => {
  if (platform === 'ios') return 'mdi-apple-ios';
  if (platform === 'android') return 'mdi-android';
  if (platform === 'extension') return 'mdi-google-chrome';
  return 'mdi-devices';
};

async function ask(method: MessageTypes, data?: PhoneProvingChange): Promise<PhoneProvingView | null> {
  const reply = await Messaging.sendToBackgroundFromOptions({ method, data }) as Reply | undefined;
  if (reply?.data?.success !== true) throw new Error('refused');
  return reply.data.proving ?? null;
}

// A later read wins: a wallet switch while one is under way must not show the earlier wallet's.
let reading = 0;
async function load(): Promise<void> {
  if (!offered.value) return;
  const mine = ++reading;
  saveFailed.value = false;
  try {
    const proving = await ask(MessageTypes.GET_PHONE_PROVING);
    if (mine !== reading) return;
    view.value = proving;
    failed.value = false;
  } catch {
    if (mine !== reading) return;
    view.value = null;
    failed.value = true;
  }
}

async function change(next: PhoneProvingChange): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  saveFailed.value = false;
  const mine = reading;
  try {
    const proving = await ask(MessageTypes.SET_PHONE_PROVING, next);
    if (mine === reading) view.value = proving;
  } catch {
    // Nothing was drawn ahead of the answer, so the switch still shows what is stored.
    if (mine === reading) saveFailed.value = true;
  } finally {
    saving.value = false;
  }
}

watch(
  [offered, () => (walletStore.loggedWallet as { id?: number } | null)?.id, () => walletStore.isLocked],
  () => { void load(); },
  { immediate: true },
);
</script>

<style scoped lang="scss">
.pp-head {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-4);
}

/* The text takes what is left and wraps in it; the switch keeps its own width (Vuetify's input
   grows and shrinks as a flex item, which squeezed the switch beside a long text). */
.pp-head-text,
.pp-device-text {
  flex: 1;
  min-width: 0;
}

.pp-switch {
  flex: 0 0 auto;
}

.pp-hint {
  color: var(--g-text-2);
  margin-top: var(--g-s-1);
  margin-bottom: 0;
}

.pp-where,
.pp-note,
.pp-requirement {
  margin-top: var(--g-s-3);
  margin-bottom: 0;
}

.pp-requirement {
  margin-bottom: var(--g-s-2);
}

.pp-failed {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
}

.pp-device {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  margin-top: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.pp-device-icon {
  flex: none;
  color: var(--g-text-3);
}
</style>
