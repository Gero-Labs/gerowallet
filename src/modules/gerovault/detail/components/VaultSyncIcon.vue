<template>
  <!-- "Your sync" as the network indicator of the top bar draws its own state: one small icon in
       the state's colour, and the words (fresh or stale, read how long ago) in its tooltip. -->
  <v-tooltip location="bottom" content-class="custom-tooltip">
    <template #activator="{ props: activatorProps }">
      <button
        type="button"
        class="vault-sync-icon"
        :class="`vault-sync-icon--${sync.state}`"
        v-bind="activatorProps"
        :aria-label="label"
        data-test="vault-sync"
        :data-state="sync.state"
      >
        <v-icon size="small" aria-hidden="true">{{ ICONS[sync.state] }}</v-icon>
      </button>
    </template>
    <span data-test="vault-sync-tooltip">{{ label }}</span>
  </v-tooltip>
</template>

<script setup lang="ts">
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { ChainReadState } from '@/modules/gerovault/detail/useVaultChain';
import { vaultSyncState, type VaultSyncState } from '@/modules/gerovault/detail/vaultSync';
import { secondsText } from '@/modules/gerovault/proposals/proposalDisplay';

defineOptions({ name: 'VaultSyncIcon' });

const props = withDefaults(defineProps<{
  /** The state of the vault's own read (its UTxOs at its address). */
  state: ChainReadState;
  /** Changes whenever a read answered (the UTxO list the reader returned). */
  readMark: unknown;
  /** Injected in tests. */
  now?: () => number;
}>(), { now: () => Date.now() });

/** The top bar's own icons for connected, connecting and disconnected. */
const ICONS: Readonly<Record<VaultSyncState['state'], string>> = {
  fresh: 'mdi-lan-connect',
  reading: 'mdi-lan-pending',
  stale: 'mdi-lan-disconnect',
};

const { t } = useTranslation();
const lastReadMs = ref<number | undefined>(undefined);
const nowMs = ref(props.now());
// Every answer, a first one or one after a new block, is a good read: its time is kept.
watch(() => [props.state, props.readMark] as const, ([state]) => {
  if (state === 'ready') {
    lastReadMs.value = props.now();
    nowMs.value = props.now();
  }
}, { immediate: true });

const timer = setInterval(() => { nowMs.value = props.now(); }, 5000);
if (getCurrentScope()) onScopeDispose(() => clearInterval(timer));

const sync = computed(() => vaultSyncState({
  lastReadMs: lastReadMs.value,
  failed: props.state === 'error' || props.state === 'unavailable',
  nowMs: nowMs.value,
}));

/** "Your sync: Fresh, read 40s ago". */
const label = computed(() => {
  const ago = sync.value.agoSeconds !== undefined ? t('gerovault.detail.sync.ago', { time: secondsText(sync.value.agoSeconds, t) }) : t('gerovault.detail.sync.never');
  return t('gerovault.detail.sync.summary', { state: t(`gerovault.detail.sync.${sync.value.state}`), read: ago });
});
</script>

<style scoped>
.vault-sync-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--g-s-5);
  height: var(--g-s-5);
  padding: 0;
  color: var(--g-accent);
  background: transparent;
  border: 0;
  border-radius: var(--g-r-pill);
  cursor: help;
}
.vault-sync-icon--reading {
  color: var(--g-warning);
}
.vault-sync-icon--stale {
  color: var(--g-error);
}
</style>
