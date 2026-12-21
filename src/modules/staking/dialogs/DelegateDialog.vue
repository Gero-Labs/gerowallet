<template>
  <BaseDialog persistent size="lg" :min-height="0" :title-lines="2"
    :isOpen="isOpen"
    @close="resetState(); $emit('close')"
    :title="t('staking.delegateYourStake')"
    :loading="loading"
    :subtitle="t('staking.delegateSubtitle', { currency: networks.resolveCurrencySymbol(loggedWallet?.chain, loggedWallet?.network) })"
  >
    <v-card-text class="px-0 pt-2 pb-4 dlg-body" style="z-index: 1" v-if="pool">
      <!-- The pool: who you delegate to, with the figures that matter for choosing. -->
      <div class="dlg-pool">
        <div class="dlg-pool-text">
          <div class="t-heading dlg-pool-name">{{ `[${pool.ticker}] ${pool.name}` }}</div>
          <div v-if="pool.description" class="t-body-sm">{{ pool.description }}</div>
          <div class="dlg-pool-id g-mono flex-wrap">
            {{ filters.truncate(pool.pool_id_bech32) }}<CopyButton class="ml-1" :value="pool.pool_id_bech32" x-small></CopyButton><ExplorerLink type="pool" :id="pool.pool_id_bech32" x-small />
          </div>
        </div>
        <v-avatar size="56" v-if="poolExtendedInfo(pool)?.info?.url_png_icon_64x64">
          <img :src="poolExtendedInfo(pool).info.url_png_icon_64x64" alt="" @error="fallbackImage" />
        </v-avatar>
      </div>

      <dl class="dlg-tiles">
        <div class="dlg-tile glass-tier">
          <dt class="t-label">{{ $t('staking.ros') }}</dt>
          <dd class="g-num">{{ pool.ros == null ? '—' : pool.ros.toLocaleString(localeTag(i18n.locale), { maximumFractionDigits: 2 }) + '%' }}</dd>
        </div>
        <div class="dlg-tile glass-tier">
          <dt class="t-label">{{ $t('staking.liveSaturation') }}</dt>
          <dd class="g-num" :style="{ color: Number(pool.live_saturation) >= 90 ? 'var(--g-warning)' : 'var(--g-success)' }">{{ pool.live_saturation == null ? '—' : Math.ceil(Number(pool.live_saturation)) + '%' }}</dd>
        </div>
        <div class="dlg-tile glass-tier">
          <dt class="t-label">{{ $t('staking.lifetimeBlocks') }}</dt>
          <dd class="g-num">{{ pool.block_count?.toLocaleString(localeTag(i18n.locale)) ?? '—' }}</dd>
        </div>
        <div class="dlg-tile glass-tier">
          <dt class="t-label">{{ $t('staking.liveDelegators') }}</dt>
          <dd class="g-num">{{ pool.live_delegators?.toLocaleString(localeTag(i18n.locale)) ?? '—' }}</dd>
        </div>
      </dl>

      <!-- The vote delegate is a separate choice, made in Governance: shown here only when none is set. -->
      <div v-if="account && !account.drep_id && !vote" class="dlg-note glass-tier" role="status" data-test="delegate-vote-note">
        <v-icon size="18" class="dlg-note-icon">mdi-information-outline</v-icon>
        <span>
          <strong>{{ $t('staking.voteSeparateTitle') }}</strong>
          {{ $t('staking.voteSeparateDesc') }}
          <router-link :to="{ name: 'governanceMe' }" @click="emit('close')">{{ $t('staking.voteSet') }}</router-link>
        </span>
      </div>

      <!-- What the delegation does, as a receipt (the Withdraw dialog's pattern). -->
      <div v-if="account" class="dlg-receipt glass-tier" data-test="delegate-receipt">
        <div class="dlg-row">
          <span class="dlg-k">{{ $t('staking.staked') }}<small>{{ $t('staking.stakedDesc') }}</small></span>
          <span class="dlg-v g-num">{{ filters.toCurrency(stakeTotal, false, 2, currency, '', true) }}</span>
        </div>
        <div v-if="vote" class="dlg-row" data-test="delegate-vote-row">
          <span class="dlg-k">{{ $t('governance.dRep') }}<small class="g-mono">{{ filters.truncate(vote.id) }}</small></span>
          <span class="dlg-v">{{ vote.name }}</span>
        </div>
        <div class="dlg-row" v-if="depositFee !== 0">
          <span class="dlg-k">{{ $t('staking.depositFee') }}<small>{{ $t('staking.depositReturned') }}</small></span>
          <span class="dlg-v g-num">{{ depositFee === null ? $t('common.loadingEllipsis') : filters.toCurrency(depositFee, false, 2, currency, '', true) }}</span>
        </div>
        <div class="dlg-row">
          <span class="dlg-k">{{ $t('signTx.networkFee') }}</span>
          <span class="dlg-v g-num">{{ filters.toCurrency(tx?.body?.fee?.toString() || '0', false, 2, currency, '', true) }}</span>
        </div>
        <div class="dlg-row dlg-row--total">
          <span class="dlg-k">{{ $t('staking.leavesWalletNow') }}</span>
          <span class="dlg-v g-num">{{ depositFee === null ? $t('common.loadingEllipsis') : filters.toCurrency(depositFee + Number(tx?.body?.fee?.toString() || '0'), false, 2, currency, '', true) }}</span>
        </div>
      </div>

      <p v-if="account" class="t-caption dlg-caption">
        <span v-if="pool.ros != null">{{ $t('staking.epochYieldLine', { amount: filters.toCurrency((Number(stakeTotal) * Number(pool.ros ?? 0)) / 100 / 73, false, 2, currency) }) }}</span>
        {{ $t('staking.canSwitchPools') }}
      </p>
    </v-card-text>
    <v-card-actions v-if="pool && account && tx && depositFee !== null" class="pa-0">
      <v-form ref="formRef" v-model="valid" class="dlg-form">
        <TransactionAuthSection
          :wallet-type="loggedWallet?.type"
          :is-prf-wallet="isPrfWallet"
          :is-signed="isSubmit"
          :loading="loading"
          :password="spendingPassword"
          @update:password="spendingPassword = $event"
          :password-label="t('staking.spendingPassword')"
          :password-rules="passwordRules"
          :submit-text="$t('staking.submitTransaction')"
          submit-color="primary"
          :submit-elevation="0"
          :show-bt-toggle="isBTSupported"
          :is-b-t="isBT"
          @update:isBT="isBT = $event"
          :usb-text="t('staking.usb')"
          :bluetooth-text="t('staking.bluetooth')"
          @passkey-success="handlePassKeyAuthSuccess"
          @passkey-error="handlePassKeyAuthError"
          @autofill-success="handlePassKeySuccess"
          @autofill-error="handlePassKeyError"
          @submit="signDelegationTx"
          @enter="signDelegationTx"
          @password-field-ref="setPasswordFieldRef"
          button-style="width: 100%"
        />
        <GButton
          v-if="!isPrfWallet"
          tier="primary"
          block
          :disabled="!valid"
          :loading="loading"
          @click="signDelegationTx()"
        >
          {{ isSubmit ? $t('staking.submitTransaction') : $t('staking.signAndDelegate') }}
        </GButton>
      </v-form>
    </v-card-actions>

    <!-- Keystone Sign Dialog -->
    <KeystoneSignDialog
      :isOpen="overlay && loggedWallet?.type === WalletType.Keystone"
      :keystoneType="keystoneType"
      :keystoneCbor="keystoneCbor"
      @close="resetState()"
      @scan="onKeystoneScan"
      @error="onKeystoneError"
      @progress="onKeystoneProgress"
    />
  </BaseDialog>
</template>
<script setup lang="ts">
import { ref, toRefs, watch, computed } from 'vue';
import { thirdPartyImageUrl } from '@/shared/utils/iconResolver';
import { useTransactionSigning } from '@/shared/composables/useTransactionSigning';
import i18n from '@/plugins/i18n';
import { localeTag } from '@/plugins/i18n.config';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import TransactionAuthSection from '@/shared/components/TransactionAuthSection.vue';
import networks from '@/utils/networks';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { delegatedStakeLovelace } from '@/shared/utils/delegatedStake';
import { networkStore } from '@/stores/networkStore';
import governanceStoreActions from '@/stores/governanceStore';
import filters from '@/shared/utils/filters';
import { Cardano } from '@cardano-sdk/core';
import { useTranslation } from '@/shared/composables/useTranslation';

const { t } = useTranslation();

interface DelegationPool {
  ticker?: string;
  name?: string;
  description?: string;
  pool_id_bech32?: string;
  block_count?: number;
  live_delegators?: number;
  live_stake?: string | number;
  ros?: number;
  live_saturation?: number;
  pool_extended_info?: string;
}

interface ExtendedPoolInfo { info?: { url_png_icon_64x64?: string } }

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false,
  },
  pool: {
    type: Object as () => DelegationPool,
  },
  /** The DRep this same transaction delegates the vote to, when the user chose both. */
  vote: {
    type: Object as () => { id: string; name?: string },
    required: false,
    default: undefined,
  },
  tx: {
    type: Object as () => Cardano.Tx,
    required: false,
    default: undefined,
  },
});

const emit = defineEmits<{ close: []; submitted: [pool: string] }>();

const { loggedWallet, account } = toRefs(walletStore);
// The whole stake the pool counts: locked UTxOs and unwithdrawn rewards too, not only what is spendable.
const stakeTotal = computed(() => delegatedStakeLovelace(account.value) ?? '0');

const depositFee = computed(() => {
  if (!props.tx?.body) return 0;

  // Read the deposit from the actual transaction, including separate registrations.
  const registrationCert = props.tx.body.certificates?.find(cert =>
    Cardano.isCertType(cert, Cardano.StakeRegistrationCertificateTypes)
  );
  if (!registrationCert) return 0;
  // A Conway registration names its deposit. The legacy StakeRegistration, which Nexus's pool-only
  // route registers a new key with, names none: the ledger takes the protocol's key deposit for it.
  const deposit = 'deposit' in registrationCert ? registrationCert.deposit : networkStore.epochParams?.stakeKeyDeposit;

  // Do not offer to sign, or quote only the fee, while a legacy deposit is unknown.
  if (deposit == null) return null;
  const amount = Number(deposit);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
});

// Use the transaction signing composable
const txRef = computed(() => props.tx);
const {
  loading,
  spendingPassword,
  isSubmit,
  isBT,
  valid,
  passwordRules,
  isPrfWallet,
  isBTSupported,
  handleSign,
  resetState,
  handlePassKeySuccess,
  handlePassKeyError,
  handlePassKeyAuthSuccess,
  handlePassKeyAuthError,
  setPasswordFieldRef,
  // Keystone state and methods
  overlay,
  keystoneType,
  keystoneCbor,
  onKeystoneScan,
  onKeystoneError,
  onKeystoneProgress,
} = useTransactionSigning({
  active: () => props.isOpen && depositFee.value !== null,
  tx: txRef,
  successMessageKey: 'staking.delegationTxSubmitted',
  onSuccess: () => {
    // The donation promised to the previous DRep ends with the vote, as in DRepDelegateDialog.
    if (props.vote) governanceStoreActions.setCompensationBps(null);
    if (props.pool?.pool_id_bech32) emit('submitted', props.pool.pool_id_bech32);
    trackUsage({ type: 'feature_done', subject: 'stake_delegate' });
  },
  onClose: () => emit('close'),
});

const formRef = ref<{ validate: () => Promise<{ valid: boolean }>; resetValidation: () => void } | null>(null);

// Counted apart from the reset below, so a dialog mounted already open counts too.
watch(() => props.isOpen, open => { if (open) trackUsage({ type: 'feature_open', subject: 'stake_delegate' }); }, { immediate: true });
watch(
  () => props.isOpen,
  val => {
    if (val) {
      resetState();
      if (formRef.value) {
        formRef.value.resetValidation();
      }
    }
  }
);

const currency = computed(() => networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network));

const signDelegationTx = async () => {
  await handleSign(formRef.value || undefined);
};

const poolExtendedInfo = (pool: DelegationPool | undefined): ExtendedPoolInfo | undefined => {
  if (pool && pool.pool_extended_info) {
    const parsed: ExtendedPoolInfo = JSON.parse(pool.pool_extended_info);
    // The operator's icon through Gero's proxies, so their host never sees who looks.
    if (parsed?.info?.url_png_icon_64x64) {
      parsed.info.url_png_icon_64x64 = thirdPartyImageUrl(parsed.info.url_png_icon_64x64) ?? '';
    }
    return parsed;
  }
  return undefined;
};

const fallbackImage = (e: Event): void => {
  const target = e.target as HTMLImageElement;
  target.src = '';
};
</script>
<style scoped>
.dlg-form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}
.dlg-body { min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: var(--g-s-4); text-align: left; }
.dlg-pool { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--g-s-4); }
.dlg-pool-text { display: flex; flex-direction: column; gap: var(--g-s-1); min-width: 0; }
.dlg-pool-id { display: flex; align-items: center; color: var(--g-text-2); }
.dlg-tiles { margin: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--g-s-3); }
.dlg-tile { border-radius: var(--g-r-in, var(--g-r-control)); padding: var(--g-s-3) var(--g-s-4); display: flex; flex-direction: column; gap: var(--g-s-1); }
.dlg-tile dd { margin: 0; font-size: 16px; font-weight: 600; color: var(--g-text-1); }
.dlg-note { display: flex; gap: var(--g-s-3); align-items: flex-start; padding: var(--g-s-3) var(--g-s-4); border-radius: var(--g-r-in, var(--g-r-control)); border: 1px solid var(--g-hairline-2); font-size: 13px; color: var(--g-text-2); }
.dlg-note strong { color: var(--g-text-1); font-weight: 600; }
.dlg-note a { color: var(--g-accent); text-decoration: underline; }
.dlg-note-icon { color: var(--g-info); flex: none; }
.dlg-receipt { border-radius: var(--g-r-in, var(--g-r-control)); padding: var(--g-s-2) var(--g-s-4); display: flex; flex-direction: column; }
.dlg-row { display: flex; justify-content: space-between; align-items: baseline; gap: var(--g-s-4); padding: var(--g-s-2) 0; border-bottom: 1px solid var(--g-hairline-1); }
.dlg-row:last-child { border-bottom: 0; }
.dlg-k { display: flex; flex-direction: column; gap: var(--g-s-1); font-size: 14px; color: var(--g-text-2); }
.dlg-k small { font-size: 12px; color: var(--g-text-2); }
.dlg-v { min-width: 0; flex-shrink: 0; max-width: 60%; font-size: 14px; color: var(--g-text-1); text-align: right; }
.dlg-row--total .dlg-k { color: var(--g-text-1); font-weight: 500; }
.dlg-row--total .dlg-v { min-width: 0; flex-shrink: 0; max-width: 60%; font-size: 18px; font-weight: 600; }
.dlg-caption { margin: 0; color: var(--g-text-2); }
@media (max-width: 735px) { .dlg-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
