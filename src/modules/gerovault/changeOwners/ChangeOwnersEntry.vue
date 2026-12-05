<template>
  <!-- Change owners (GV-110) on the Owners card: the status of a change under way, or the way to start one. -->
  <ChangeOwnersStatus v-if="shown.ownerChange" :record="shown" :wallet-id="walletId" :wallets="geroStore.wallets" @changed="shown = $event" />
  <GButton v-else-if="canChangeOwners" tier="secondary" compact class="change-entry" data-test="change-owners-open" @click="open = true">
    {{ $t('gerovault.changeOwners.open') }}
  </GButton>
  <ChangeOwnersDialog
    v-if="open"
    :is-open="open"
    :record="shown"
    :wallet-id="walletId"
    :wallets="geroStore.wallets"
    :facts="carryFacts"
    @started="shown = $event"
    @close="open = false"
  />
</template>

<script setup lang="ts">
/**
 * Change owners starts a NEW vault, so it is offered only where creating one is (the release gate,
 * `vaultNetworkOpenNow`): an owner of an accepted vault, on a network open to new vaults, before any
 * close-out. It lives here and not in the proposals card, which never reads the release flags (the
 * way out of a vault never waits for them, `releaseGate.spec.ts`).
 *
 * The vault page loads its record once and keeps it alive, so this reads it again whenever it is
 * shown again: the Create page writes the change's progress on it from another route.
 */
import { computed, onActivated, ref, shallowRef, watch } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { vaultStore } from '@/db/vaultStore';
import { geroStore } from '@/stores/geroStore';
import { walletStore } from '@/stores/walletStore';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import { vaultNetworkOpenNow } from '@/modules/gerovault/release/releaseGate';
import ChangeOwnersDialog from './ChangeOwnersDialog.vue';
import ChangeOwnersStatus from './ChangeOwnersStatus.vue';

defineOptions({ name: 'ChangeOwnersEntry' });

const props = defineProps<{ record: VaultRecord; walletId: number }>();

/** The record as this entry last wrote or read it. */
const shown = shallowRef<VaultRecord>(props.record);
watch(() => props.record, record => { shown.value = record; });
onActivated(async () => {
  const fresh = await vaultStore.get(props.walletId, props.record.vaultId).catch(() => undefined);
  if (fresh) shown.value = fresh;
});
const open = ref(false);

const canChangeOwners = computed(() => {
  const r = shown.value;
  return r.status === 'accepted' && r.closeOut === undefined && r.participants.some(p => p.self && p.role === 'owner') && vaultNetworkOpenNow(r.network);
});

/** Contacts on this device saved with this vault's address: they keep pointing here after the move. */
const carryFacts = computed(() => {
  const address = vaultFacts(props.record)?.addresses.base;
  if (!address) return {};
  const contacts = Object.values((walletStore.contacts ?? {}) as Record<string, { address?: unknown }>);
  return { contactsNamingVault: contacts.filter(c => c?.address === String(address)).length };
});
</script>

<style scoped>
.change-entry {
  align-self: flex-start;
}
</style>
