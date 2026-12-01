<template>
  <!-- A vault being closed out, or closed out (GV-91, the design canvas's "Vault: closed out"). -->
  <section class="glass-panel closed-banner" aria-labelledby="closed-banner-title" data-test="vault-closed-banner">
    <h2 id="closed-banner-title" class="t-heading closed-banner__title" data-test="vault-closed-title">{{ title }}</h2>
    <p class="t-body-sm closed-banner__text">{{ body }}</p>
    <router-link v-if="target" :to="{ name: GEROVAULT_VAULT_ROUTE, params: { vaultId: target.vaultId } }" class="t-body-sm" data-test="vault-migrated-open">
      {{ $t('gerovault.migrated.open', { name: target.name }) }}
    </router-link>

    <template v-if="closed && holds">
      <GNote role="status" data-test="vault-closed-deposit">{{ target ? $t('gerovault.migrated.deposit', { amount: amountText, name: target.name }) : $t('gerovault.closed.deposit', { amount: amountText }) }}</GNote>
      <GButton tier="primary" compact class="closed-banner__action" data-test="vault-closed-sweep" @click="open('closeOut')">{{ $t('gerovault.closed.sweep') }}</GButton>
    </template>
    <div v-else-if="closed && balanceKnown && !watching" class="glass-tier closed-banner__remove" data-test="vault-closed-empty">
      <span class="closed-banner__remove-text">
        <span class="t-body closed-banner__strong">{{ $t('gerovault.closed.empty') }}</span>
        <span class="t-caption">{{ $t('gerovault.closed.emptyHint') }}</span>
      </span>
      <GButton tier="destructive" compact data-test="vault-closed-remove" @click="open('remove')">{{ $t('gerovault.remove.confirm') }}</GButton>
    </div>
    <GButton v-else-if="!closed" tier="secondary" compact class="closed-banner__action" data-test="vault-closed-continue" @click="open('closeOut')">{{ $t('gerovault.closed.continue') }}</GButton>

    <!-- A vault with a dated backup path (GV-70): late arrivals are the backup holders' too once it opens. -->
    <GNote v-if="backupLine" :tone="backupLine.passed ? 'warning' : undefined" role="status" data-test="vault-closed-backup">{{ backupLine.text }}</GNote>
    <p class="t-caption closed-banner__text">{{ $t('gerovault.closed.disclosure') }}</p>
  </section>
</template>

<script setup lang="ts">
/**
 * The vault page's notice for a close-out (GV-91): while it runs, a way back to it; once the vault
 * was seen closed (`closeOut.closedAt`), anything at the address is a deposit made afterwards, and
 * the notice offers to sweep it, or, with nothing there, to remove the vault from this wallet.
 * The actions open the Settings tab's dialogs (`?closeOut=1`, `?remove=1`).
 */
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import { GEROVAULT_TAB_ROUTES, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { displayLabel } from '@/shared/gerovault';
import { MIGRATION_WATCH_MS } from './useClosedVaultDeposits';
import { vaultBackupStatus } from '@/modules/gerovault/backup/backupCountdown';
import { adaText } from '@/modules/gerovault/spend/display';

defineOptions({ name: 'VaultClosedBanner' });

const props = defineProps<{
  record: VaultRecord;
  balance?: Pick<VaultBalance, 'lovelace' | 'assets' | 'utxoCount'>;
  balanceKnown: boolean;
  /** The vault's transactions, for a migration's "k of N". */
  history?: readonly { readonly txHash: string }[];
  /** The wallet's vaults, to name the vault a migration moves to. */
  vaults?: readonly VaultRecord[];
  now?: () => number;
}>();

const { t } = useTranslation();
const router = useRouter();
const backupLine = computed(() => {
  const status = vaultBackupStatus(props.record, (props.now ?? Date.now)());
  if (!status) return undefined;
  const date = new Date(status.countdown.opensAtMs).toLocaleString();
  const passed = status.countdown.phase === 'passed';
  return { passed, text: t(passed ? 'gerovault.backup.lateArrivalsPassed' : 'gerovault.backup.lateArrivals', { date }) };
});
const closed = computed(() => props.record.closeOut?.closedAt !== undefined);
// A migration (GV-32): the vault it moves to, how many of its moves are on chain, and how long the
// old address stays watched.
const target = computed(() => {
  const id = props.record.closeOut?.toVaultId;
  if (!id) return null;
  const vault = props.vaults?.find(v => v.vaultId === id);
  return { vaultId: id, name: vault?.name ? displayLabel(vault.name) : t('gerovault.closeOut.pickVault') };
});
const moves = computed(() => {
  const ids = props.record.closeOut?.batchTxIds ?? [];
  const seen = new Set((props.history ?? []).map(h => h.txHash.toLowerCase()));
  return { done: ids.filter(id => seen.has(id)).length, total: ids.length };
});
const watchedUntil = computed(() => {
  const closedAt = props.record.closeOut?.closedAt;
  return closedAt === undefined ? undefined : closedAt + MIGRATION_WATCH_MS;
});
const watching = computed(() => !!target.value && watchedUntil.value !== undefined && (props.now ?? Date.now)() < watchedUntil.value);
const title = computed(() => {
  if (target.value) {
    if (closed.value) return t('gerovault.migrated.title', { name: target.value.name });
    return moves.value.total > 0
      ? t('gerovault.migrated.migratingCount', { name: target.value.name, k: moves.value.done, n: moves.value.total })
      : t('gerovault.migrated.migrating', { name: target.value.name });
  }
  return t(closed.value ? 'gerovault.closed.title' : 'gerovault.closed.closingTitle');
});
const body = computed(() => {
  if (target.value) {
    if (!closed.value) return t('gerovault.migrated.migratingBody');
    return watching.value
      ? t('gerovault.migrated.watched', { date: new Date(watchedUntil.value as number).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) })
      : t('gerovault.migrated.watchEnded');
  }
  return t(closed.value ? 'gerovault.closed.body' : 'gerovault.closed.closingBody');
});
const holds = computed(() => props.balanceKnown && !!props.balance && props.balance.utxoCount > 0);
const amountText = computed(() => {
  const b = props.balance;
  if (!b) return '';
  const ada = `${adaText(b.lovelace)} ADA`;
  return b.assets.length > 0 ? t('gerovault.remove.balanceTokens', { ada, n: b.assets.length }) : ada;
});

function open(which: 'closeOut' | 'remove'): void {
  void router?.push({ name: GEROVAULT_TAB_ROUTES.settings, params: { vaultId: props.record.vaultId }, query: { [which]: '1' } });
}
</script>

<style scoped lang="scss">
.closed-banner { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-5); }
.closed-banner__title { margin: 0; }
.closed-banner__text { margin: 0; color: var(--g-text-2); }
.closed-banner__action { align-self: flex-start; }
.closed-banner__remove { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-4); flex-wrap: wrap; padding: var(--g-s-3) var(--g-s-4); }
.closed-banner__remove-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.closed-banner__strong { color: var(--g-text-1); }
</style>
