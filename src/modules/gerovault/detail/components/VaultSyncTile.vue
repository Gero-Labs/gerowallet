<template>
  <!-- "Your sync": is what this device shows of the vault fresh. Read again after every block. -->
  <section class="vault-sync glass-panel" data-test="vault-sync" role="status">
    <div class="vault-sync__head">
      <h2 class="t-label">{{ $t('gerovault.detail.sync.title') }}</h2>
      <InfoTooltip :label="$t('gerovault.detail.sync.aboutLabel')" :text="$t('gerovault.detail.sync.about')" />
    </div>
    <p class="t-display vault-sync__state" :class="`vault-sync__state--${sync.state}`" data-test="vault-sync-state">
      {{ $t(`gerovault.detail.sync.${sync.state}`) }}
    </p>
    <p class="t-caption g-num vault-sync__ago" data-test="vault-sync-ago">
      {{ sync.agoSeconds !== undefined ? $t('gerovault.detail.sync.ago', { time: secondsText(sync.agoSeconds, t) }) : $t('gerovault.detail.sync.never') }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import type { ChainReadState } from '@/modules/gerovault/detail/useVaultChain';
import { useTranslation } from '@/shared/composables/useTranslation';
import { vaultSyncState } from '@/modules/gerovault/detail/vaultSync';
import { secondsText } from '@/modules/gerovault/proposals/proposalDisplay';

defineOptions({ name: 'VaultSyncTile' });

const { t } = useTranslation();

const props = withDefaults(defineProps<{
  /** The state of the vault's own read (its UTxOs at its address). */
  state: ChainReadState;
  /** Changes whenever a read answered (the UTxO list the reader returned). */
  readMark: unknown;
  /** Injected in tests. */
  now?: () => number;
}>(), { now: () => Date.now() });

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
</script>

<style scoped>
.vault-sync {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
}
.vault-sync__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.vault-sync__head h2,
.vault-sync__state,
.vault-sync__ago {
  margin: 0;
}
.vault-sync__state--fresh {
  color: var(--g-success);
}
.vault-sync__state--stale {
  color: var(--g-warning);
}
.vault-sync__state--reading,
.vault-sync__ago {
  color: var(--g-text-2);
}
</style>
