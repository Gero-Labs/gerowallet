<template>
  <!-- A vault being closed out, or closed out (GV-91, the design canvas's "Vault: closed out"). -->
  <section class="glass-panel closed-banner" aria-labelledby="closed-banner-title" data-test="vault-closed-banner">
    <h2 id="closed-banner-title" class="t-heading closed-banner__title">
      {{ $t(closed ? 'gerovault.closed.title' : 'gerovault.closed.closingTitle') }}
    </h2>
    <p class="t-body-sm closed-banner__text">{{ $t(closed ? 'gerovault.closed.body' : 'gerovault.closed.closingBody') }}</p>

    <template v-if="closed && holds">
      <GNote role="status" data-test="vault-closed-deposit">{{ $t('gerovault.closed.deposit', { amount: amountText }) }}</GNote>
      <GButton tier="primary" compact class="closed-banner__action" data-test="vault-closed-sweep" @click="open('closeOut')">{{ $t('gerovault.closed.sweep') }}</GButton>
    </template>
    <div v-else-if="closed && balanceKnown" class="glass-tier closed-banner__remove" data-test="vault-closed-empty">
      <span class="closed-banner__remove-text">
        <span class="t-body closed-banner__strong">{{ $t('gerovault.closed.empty') }}</span>
        <span class="t-caption">{{ $t('gerovault.closed.emptyHint') }}</span>
      </span>
      <GButton tier="destructive" compact data-test="vault-closed-remove" @click="open('remove')">{{ $t('gerovault.remove.confirm') }}</GButton>
    </div>
    <GButton v-else-if="!closed" tier="secondary" compact class="closed-banner__action" data-test="vault-closed-continue" @click="open('closeOut')">{{ $t('gerovault.closed.continue') }}</GButton>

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
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { adaText } from '@/modules/gerovault/spend/display';

defineOptions({ name: 'VaultClosedBanner' });

const props = defineProps<{
  record: VaultRecord;
  balance?: Pick<VaultBalance, 'lovelace' | 'assets' | 'utxoCount'>;
  balanceKnown: boolean;
}>();

const { t } = useTranslation();
const router = useRouter();
const closed = computed(() => props.record.closeOut?.closedAt !== undefined);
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
