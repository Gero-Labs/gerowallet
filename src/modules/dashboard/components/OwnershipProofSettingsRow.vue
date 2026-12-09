<template>
  <v-row v-if="OWNERSHIP_ENABLED" no-gutters class="proof-setting pa-4">
    <v-col cols="9" class="text-left">
      <div class="proof-title">
        <h3>
          {{ t('settings.ownership.title') }}
          <v-icon v-if="isNew" class="proof-new ml-1" color="error" size="x-small" aria-hidden="true">mdi-circle</v-icon>
        </h3>
        <span class="t-caption">{{ t('settings.ownership.beta') }}</span>
      </div>
      <p v-if="enabled && lastCheck" id="ownership-help" class="proof-last-check t-body-sm mt-1 mb-0" role="status">
        <v-icon size="16" aria-hidden="true">mdi-check-circle-outline</v-icon>
        {{ t('settings.ownership.lastCheck') }}
        <time :datetime="lastCheck.toISOString()">{{ lastCheck.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) }}</time>
      </p>
      <p v-else id="ownership-help" class="t-body-sm mt-1 mb-0">{{ t('settings.ownership.helper') }}</p>
      <p v-if="historyError" class="t-caption mt-1 mb-0 proof-error" role="alert">{{ t('settings.ownership.historyError') }}</p>
      <p v-if="saveError" class="t-caption mt-1 mb-0 proof-error" role="alert">{{ t('settings.ownership.preference') }}</p>
      <div class="d-flex flex-wrap ga-2 mt-2">
        <GButton v-if="enabled" compact :disabled="busy" @click="seen(); open = true">
          <v-icon start size="small">mdi-shield-key-outline</v-icon>
          {{ t(lastCheck ? 'settings.ownership.again' : 'settings.ownership.open') }}
        </GButton>
        <GButton compact tier="tertiary" class="proof-guide-open" @click="seen(); guide = true">
          {{ t('settings.ownership.intro.learn') }}
        </GButton>
      </div>
    </v-col>
    <v-col cols="3" class="d-flex">
      <ToggleSwitch
        class="ma-auto"
        :model-value="enabled"
        :label="t('settings.ownership.title')"
        describedby="ownership-help"
        :disabled="busy"
        text-left="OFF"
        text-right="ON"
        font-size="10px"
        @update:model-value="save"
      />
    </v-col>
    <OwnershipGuide v-if="guide" @close="guide = false" />
    <OwnershipProofDialog
      v-if="enabled && open"
      :wallet-id="walletId"
      :secrets-id="secretsId"
      :prf="prf"
      :wallet-name="walletName"
      @verified="rememberCheck"
      @close="open = false"
    />
  </v-row>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import {
  isOwnershipEnabled, onOwnershipEnabledChange, recordOwnershipCheck, setOwnershipEnabled,
} from '@/chains/cardano/ownership/preference';
import { useTranslation } from '@/shared/composables/useTranslation';
import { isFeatureNew, markFeatureAsSeen } from '@/shared/composables/useFeatureNotifications';
import GButton from '@/shared/components/GButton/GButton.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import OwnershipProofDialog from './OwnershipProofDialog.vue';
import OwnershipGuide from './OwnershipGuide.vue';

const props = defineProps<{ walletId: number; secretsId: number; walletName: string; accountPublicKey?: string; prf?: boolean }>();
const { t } = useTranslation();
const enabled = ref(false);
const busy = ref(true);
const saveError = ref(false);
const lastCheck = ref<Date>();
const historyError = ref(false);
const open = ref(false);
const guide = ref(false);
let unsubscribe: (() => void) | undefined;
let revision = 0;

// The "new in this release" dot. It goes once the row is used, and when the row leaves
// the screen: this row is mounted only while its Security tab is open.
const FEATURE_ID = 'settings.security.ownershipProof';
const isNew = computed(() => isFeatureNew(FEATURE_ID));
function seen(): void {
  if (isNew.value) markFeatureAsSeen(FEATURE_ID);
}

async function rememberCheck(): Promise<void> {
  if (!enabled.value || !open.value) return;
  const current = revision;
  try {
    await recordOwnershipCheck(props.walletId, props.accountPublicKey ?? '');
  } catch {
    if (current === revision) historyError.value = true;
  }
}

function update(value: boolean, checkedAt?: number): void {
  revision++;
  lastCheck.value = value && checkedAt ? new Date(checkedAt) : undefined;
  historyError.value = false;
  if (!value) open.value = false;
  enabled.value = value;
  saveError.value = false;
}

// The parent keys this row by account. Ignore late reads if a newer preference
// arrived from another extension window, including during the initial load.
onMounted(async () => {
  if (!OWNERSHIP_ENABLED) return;
  try {
    unsubscribe = onOwnershipEnabledChange(props.walletId, update, props.accountPublicKey);
    const value = await isOwnershipEnabled(props.walletId);
    if (!revision) update(value);
  } catch {
    saveError.value = true;
  } finally {
    busy.value = false;
  }
});
onBeforeUnmount(() => {
  unsubscribe?.();
  seen();
});

async function save(value: boolean): Promise<void> {
  if (busy.value) return;
  seen();
  const current = revision;
  busy.value = true;
  if (!value) open.value = false;
  try {
    await setOwnershipEnabled(props.walletId, value);
    if (revision === current) update(value);
  } catch {
    saveError.value = true;
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.proof-setting { margin-block: var(--g-s-3); border: 1px solid var(--g-hairline-1); border-radius: var(--g-r-control); background: var(--g-raised); color: var(--g-text-1); }
.proof-setting .v-col-9 { text-align: left; }
.proof-title { display: flex; align-items: center; flex-wrap: wrap; gap: var(--g-s-2); }
.proof-title h3 { color: var(--g-text-1); }
.proof-title span { color: var(--g-accent); font-weight: 600; }
.proof-last-check { display: flex; flex-wrap: wrap; gap: var(--g-s-1) var(--g-s-2); align-items: center; }
.proof-last-check .v-icon { color: var(--g-success); }
.proof-last-check time { color: var(--g-text-2); }
.proof-error { color: var(--g-error); }
</style>
