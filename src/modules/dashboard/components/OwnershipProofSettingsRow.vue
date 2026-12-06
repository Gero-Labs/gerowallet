<template>
  <v-row no-gutters class="py-2">
    <v-col cols="9" class="text-left">
      <div class="proof-title">
        <h3>{{ t('settings.ownership.title') }}</h3>
        <span class="t-caption">{{ t('settings.ownership.beta') }}</span>
      </div>
      <span id="ownership-help" class="helper my-0">{{ t('settings.ownership.helper') }}</span>
      <p v-if="saveError" class="t-caption mt-1 mb-0 proof-error" role="alert">{{ t('settings.ownership.preference') }}</p>
      <div v-if="enabled" class="mt-2">
        <GButton compact :disabled="busy" @click="open = true">
          <v-icon start size="small">mdi-shield-key-outline</v-icon>
          {{ t('settings.ownership.open') }}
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
    <OwnershipProofDialog
      v-if="enabled && open"
      :wallet-id="walletId"
      :secrets-id="secretsId"
      :prf="prf"
      :wallet-name="walletName"
      @close="open = false"
    />
  </v-row>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { isOwnershipEnabled, onOwnershipEnabledChange, setOwnershipEnabled } from '@/chains/cardano/ownership/preference';
import { useTranslation } from '@/shared/composables/useTranslation';
import GButton from '@/shared/components/GButton/GButton.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import OwnershipProofDialog from './OwnershipProofDialog.vue';

const props = defineProps<{ walletId: number; secretsId: number; walletName: string; prf?: boolean }>();
const { t } = useTranslation();
const enabled = ref(false);
const busy = ref(true);
const saveError = ref(false);
const open = ref(false);
let unsubscribe: (() => void) | undefined;
let revision = 0;

function update(value: boolean): void {
  revision++;
  if (!value) open.value = false;
  enabled.value = value;
  saveError.value = false;
}

// The parent keys this row by account. Ignore late reads if a newer preference
// arrived from another extension window, including during the initial load.
onMounted(async () => {
  try {
    unsubscribe = onOwnershipEnabledChange(props.walletId, update);
    const value = await isOwnershipEnabled(props.walletId);
    if (!revision) update(value);
  } catch {
    saveError.value = true;
  } finally {
    busy.value = false;
  }
});
onBeforeUnmount(() => unsubscribe?.());

async function save(value: boolean): Promise<void> {
  if (busy.value) return;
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
.proof-title { display: flex; align-items: center; flex-wrap: wrap; gap: var(--g-s-2); }
.proof-title h3 { color: var(--g-text-1); }
.proof-title span { color: var(--g-accent); font-weight: 600; }
.proof-error { color: var(--g-error); }
</style>
