<template>
  <TaxPanel
    subject="account"
    :metadata="metadata"
    :wallet="wallet"
    :others="together.offered"
    :together-hint="together.unproved > 0 ? t('tax.account.togetherHint') : undefined"
    :transport="transport"
    :now="now"
    :debounce-ms="debounceMs"
    @view="emit('view', $event)"
  >
    <template #proof="{ stakeAddresses }">
      <template v-if="ownStake && stakeAddresses.includes(ownStake)">
        <p v-if="outcomeText" class="t-body-sm tax-account__outcome" role="status" data-test="tax-proof-outcome">{{ outcomeText }}</p>
        <GButton
          v-if="canProve"
          tier="primary"
          compact
          :disabled="busyUntil !== null"
          data-test="tax-proof-sign"
          @click="proofOpen = true"
        >{{ t('tax.proof.sign') }}</GButton>
      </template>
      <p v-else class="t-body-sm tax-account__outcome" data-test="tax-proof-other">{{ t('tax.proof.otherAccount') }}</p>
    </template>
  </TaxPanel>
  <TaxProofDialog
    v-if="ownStake && method !== 'unavailable'"
    :is-open="proofOpen"
    :stake-address="ownStake"
    :transport="transport"
    @done="onProof"
    @close="proofOpen = false"
  />
</template>

<script setup lang="ts">
/**
 * History › Tax for a Cardano account (`TaxPanel`, subject `account`): the account's mainnet stake
 * address, its proof of the stake key (`TaxProofDialog`, `taxGrants.ts`), and the wallets it can be
 * read together with (`accountTax.ts`). Behind `isTaxViewEnabled`; the host decides when to show it.
 */
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { walletDisplayName } from '@/shared/utils/walletAccount';
import { getRewardAddress } from '@/chrome/serialization';
import { walletStore } from '@/stores/walletStore';
import { readPublicMessage } from '@/shared/utils/cip20';
import type { TaxMetadata } from './taxCsv';
import { geroStore } from '@/stores/geroStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { WalletType, type Wallet } from '@/models/types';
import { useGerovaultStore } from '@/modules/gerovault/detail/context';
import { otherTaxVaults } from '@/modules/gerovault/tax/taxVaults';
import type { HistoryView } from './HistoryViewSwitch.vue';
import TaxPanel from './TaxPanel.vue';
import TaxProofDialog from './TaxProofDialog.vue';
import { accountTaxStakeAddress, accountTaxTogether, taxNetworkOf, taxProofMethod, type TaxAccountRecord } from './accountTax';
import type { TaxTransport } from './taxClient';
import { readable, type TaxGrantOutcome } from './taxGrants';
import type { TaxOwnWallet, TaxWallet } from './taxWallets';

defineOptions({ name: 'AccountTaxPanel' });

defineProps<{
  /** Tests hand these in. */
  transport?: TaxTransport;
  now?: () => number;
  debounceMs?: number;
}>();
const emit = defineEmits<{ view: [view: HistoryView] }>();

const { t } = useTranslation();
const logged = computed(() => walletStore.loggedWallet as Wallet | null);
const wallets = computed(() => Object.values(geroStore.wallets ?? {}) as TaxAccountRecord[]);
const method = computed(() => taxProofMethod(logged.value));

/** An account's reward address from its xpub, worked out once per key. */
const derived = new Map<string, string | undefined>();
function derivedStake(w: Pick<Wallet, 'chain' | 'network' | 'publicKey' | 'type'>): string | undefined {
  if (!w.publicKey || w.type === WalletType.Watch) return undefined;
  const key = `${w.network}|${w.publicKey}`;
  if (!derived.has(key)) {
    try {
      derived.set(key, getRewardAddress(w.publicKey, w.chain, w.network).toBech32());
    } catch {
      derived.set(key, undefined);
    }
  }
  return derived.get(key);
}

const ownStake = computed(() => {
  const w = logged.value;
  return accountTaxStakeAddress(w, [w?.stakeAddress, walletStore.keys?.stake?.[0]?.address]);
});
const wallet = computed<TaxOwnWallet>(() => {
  const w = logged.value;
  return {
    id: String(w?.id ?? ''),
    name: w ? walletDisplayName(w as TaxAccountRecord, wallets.value) : '',
    network: taxNetworkOf(w),
    stakeAddress: ownStake.value,
  };
});

const metadata = computed<TaxMetadata | undefined>(() => {
  const stake = ownStake.value;
  if (!stake) return undefined;
  const publicMessages = new Map<string, readonly string[]>();
  for (const tx of walletStore.transactions ?? []) {
    const lines = readPublicMessage(tx.auxiliaryData?.blob);
    if (lines && typeof tx.id === 'string') publicMessages.set(tx.id.toLowerCase(), lines);
  }
  return { wallet: stake, publicMessages };
});

// The logged wallet's accepted mainnet vaults: a script stake address needs no proof.
const vaultStore = useGerovaultStore();
const vaults = shallowRef<readonly TaxWallet[]>([]);
watch([() => logged.value?.id, () => featureFlagsStore.state.flags.isVaultsEnabled], async ([id, on]) => {
  vaults.value = [];
  if (typeof id !== 'number' || on !== true) return;
  try {
    const records = await vaultStore.list(id);
    if (logged.value?.id !== id) return;
    const nameOf = (r: (typeof records)[number]): string => (r.name ? displayLabel(r.name) : t('gerovault.vault.title'));
    vaults.value = otherTaxVaults(records, '', nameOf).map(v => ({ id: v.vaultId, name: v.name, stakeAddress: v.stakeAddress }));
  } catch {
    vaults.value = [];
  }
}, { immediate: true });

const together = computed(() => accountTaxTogether(
  { id: logged.value?.id ?? -1 },
  wallets.value,
  w => (w.id === logged.value?.id ? ownStake.value : accountTaxStakeAddress(w, [w.stakeAddress, derivedStake(w as Wallet)])),
  a => readable(a),
  vaults.value,
));

// ── The proof's outcome, shown in the panel's card until the next try.
const proofOpen = ref(false);
const outcome = ref<TaxGrantOutcome | null>(null);
const busyUntil = ref<number | null>(null);
let busyTimer: ReturnType<typeof setTimeout> | null = null;
const canProve = computed(() =>
  method.value !== 'unavailable' && outcome.value?.kind !== 'badStakeAddress' && outcome.value?.kind !== 'unavailable');
const outcomeText = computed(() => {
  if (method.value === 'unavailable') return t('tax.proof.unavailableWallet');
  const o = outcome.value;
  switch (o?.kind) {
    case 'declined': return t('tax.proof.declined');
    case 'authFailed': return t('tax.proof.authFailed');
    case 'failed': return t('tax.proof.failed');
    case 'busy': return t('tax.proof.busy', { seconds: Math.ceil(o.retryAfterMs / 1000) });
    case 'badStakeAddress': return t('tax.proof.unavailableWallet');
    case 'unavailable': return t('tax.stopped.unavailable');
    default: return '';
  }
});

function onProof(result: TaxGrantOutcome): void {
  proofOpen.value = false;
  outcome.value = result.kind === 'granted' ? null : result;
  if (busyTimer !== null) clearTimeout(busyTimer);
  busyTimer = null;
  busyUntil.value = null;
  if (result.kind === 'busy') {
    busyUntil.value = Date.now() + result.retryAfterMs;
    busyTimer = setTimeout(() => {
      busyTimer = null;
      busyUntil.value = null;
    }, result.retryAfterMs);
  }
}

// Another account's outcome is not this one's: closing it clears the outcome and the wait.
watch(() => logged.value?.id, () => onProof({ kind: 'granted' }));
if (getCurrentScope()) onScopeDispose(() => { if (busyTimer !== null) clearTimeout(busyTimer); });
</script>

<style scoped lang="scss">
.tax-account__outcome {
  color: var(--g-text-2);
}
</style>
