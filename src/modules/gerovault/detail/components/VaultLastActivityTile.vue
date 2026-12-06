<template>
  <!-- "Last activity": the newest transaction of the vault in one line. The whole tile opens that
       transaction's details in History. Shown only once there is one this device has read. -->
  <router-link class="vault-last glass-panel" :to="to" data-test="vault-last-activity">
    <span class="t-label vault-last__title">{{ $t('gerovault.history.last.title') }}</span>
    <span class="t-heading g-num vault-last__what" :class="`vault-last__what--${entry.kind}`" data-test="vault-last-activity-text">{{ lastActivityText(entry, t) }}</span>
    <span class="t-caption g-num vault-last__when" data-test="vault-last-activity-when">{{ agoLine(item.blockTime, nowMs, t) || $t('gerovault.detail.history.pending') }}</span>
  </router-link>
</template>

<script setup lang="ts">
import { computed, getCurrentScope, onScopeDispose, ref } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { agoLine, lastActivityText } from '@/modules/gerovault/history/historyDisplay';
import type { LedgerEntry } from '@/modules/gerovault/history/ledger';

defineOptions({ name: 'VaultLastActivityTile' });

const props = withDefaults(defineProps<{
  vaultId: string;
  /** The newest transaction the chain reader lists, and what this device worked out it did. */
  item: VaultHistoryEntry;
  entry: LedgerEntry;
  /** Injected in tests. */
  now?: () => number;
}>(), { now: () => Date.now() });

const { t } = useTranslation();
const nowMs = ref(props.now());
const timer = setInterval(() => { nowMs.value = props.now(); }, 30_000);
if (getCurrentScope()) onScopeDispose(() => clearInterval(timer));

/** History, with this transaction's details open. */
const to = computed(() => ({ name: GEROVAULT_TAB_ROUTES.history, params: { vaultId: props.vaultId }, query: { tx: props.item.txHash } }));
</script>

<style scoped>
.vault-last {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
  padding: var(--g-s-4);
  color: inherit;
  text-decoration: none;
  border-radius: var(--g-r-card);
}
.vault-last__title,
.vault-last__when {
  color: var(--g-text-2);
}
/* Same head height as the address card, whose head holds a compact button. */
.vault-last__title {
  display: flex;
  align-items: center;
  min-height: var(--g-btn-h-compact);
}
.vault-last__what {
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.vault-last__what--received {
  color: var(--g-success);
}
</style>
