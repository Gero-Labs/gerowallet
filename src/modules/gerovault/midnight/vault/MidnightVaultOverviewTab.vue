<template>
  <!-- Placeholder from the scaffolding: the Overview tab (balance, owners, actions, open requests). This folder's screen replaces this file. -->
  <div class="d-flex flex-column ga-4" data-test="gvm-placeholder">
    <!-- The re-verification after an applied owner, policy or guardian change. It needs the stored
         record and a state read of the vault. No state read reaches this placeholder yet (the
         contract client is not built), so it shows nothing here: the vault screen passes its read. -->
    <MidnightReverifyPanel
      v-if="walletId !== undefined && record"
      :wallet-id="walletId"
      :vault-id="vaultId"
      :record="record"
      :state="null"
      @reverified="record = $event"
    />
    <section class="glass-panel">
      <EmptyState icon="mdi-shield-lock-outline" :message="$t('common.comingSoon')" />
    </section>
    <MidnightRequestList v-if="walletId !== undefined" :wallet-id="walletId" :vault-id="vaultId" />
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import MidnightRequestList from '@/modules/gerovault/midnight/approve/MidnightRequestList.vue';
import { midnightVaultStore } from '@/db/midnightVaultStore';
import type { MidnightVaultRecord } from '../contracts';
import MidnightReverifyPanel from './MidnightReverifyPanel.vue';
import { useMidnightVaultRoute } from './vaultRoute';

defineOptions({ name: 'MidnightVaultOverviewTab' });

const { walletId, vaultId } = useMidnightVaultRoute();

/** The stored record of the route's vault; null while it loads, when there is none, or when the store cannot be read. */
const record = ref<MidnightVaultRecord | null>(null);
watch([walletId, vaultId], async ([wallet, vault]) => {
  record.value = null;
  if (wallet === undefined || vault === '') return;
  try {
    const found = (await midnightVaultStore.get(wallet, vault)) ?? null;
    if (walletId.value === wallet && vaultId.value === vault) record.value = found;
  } catch {
    // Nothing to verify again without a record: the panel stays hidden.
  }
}, { immediate: true });
</script>
