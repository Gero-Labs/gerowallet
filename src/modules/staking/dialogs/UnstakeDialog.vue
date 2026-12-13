<template>
  <BaseDialog :width="850"
    :isOpen="isOpen"
    @close="resetState(); $emit('close')"
    :min-height="300"
    :title="t('staking.unstakeFromPool')"
    :subtitle="t('staking.unstakeSubtitle')"
    :loading="loading"
    :persistent="false"
  >
    <v-card-text class="px-3 unstake-body" style="z-index: 1">
      <!-- Rewards pending and no vote delegate: two separate actions, in order. Stopping pays the rewards
           out, and the ledger releases rewards only from a stake with a vote delegate (issue 951). -->
      <template v-if="drepBlocked">
        <div class="unstake-note" role="status" data-test="unstake-vote-first">
          <v-icon size="18" class="unstake-note-icon">mdi-alert-outline</v-icon>
          <span><strong>{{ $t('staking.voteFirstTitle') }}</strong> {{ $t('staking.voteFirstDesc') }}</span>
        </div>
        <ol class="unstake-steps" :aria-label="$t('staking.stepsLabel')">
          <li class="unstake-step unstake-step--on" aria-current="step"><span class="unstake-step-n">1</span>{{ $t('staking.voteSet') }}</li>
          <li class="unstake-step"><span class="unstake-step-n">2</span>{{ $t('staking.unstakeFromPool') }}</li>
        </ol>
      </template>

      <!-- What stopping does, as a receipt (the Withdraw dialog's pattern). -->
      <template v-else-if="account && tx">
        <div class="unstake-receipt glass-tier" data-test="unstake-receipt">
          <div class="unstake-row">
            <span class="unstake-k">{{ $t('staking.rewards') }}</span>
            <span class="unstake-v g-num">{{ filters.toCurrency(withdrawals) }}</span>
          </div>
          <div class="unstake-row" v-if="depositFee > 0">
            <span class="unstake-k">{{ $t('staking.depositFeeReturn') }}</span>
            <span class="unstake-v g-num">{{ filters.toCurrency(depositFee) }}</span>
          </div>
          <div class="unstake-row">
            <span class="unstake-k">{{ $t('signTx.networkFee') }}</span>
            <span class="unstake-v g-num">−{{ filters.toCurrency(tx?.body?.fee?.toString() || '0') }}</span>
          </div>
          <div class="unstake-row unstake-row--total">
            <span class="unstake-k">{{ $t('governance.youReceive') }}</span>
            <span class="unstake-v g-num">{{ filters.toCurrency(Number(withdrawals) + Number(depositFee) - Number(tx?.body?.fee?.toString() || '0')) }}</span>
          </div>
        </div>
        <ul class="unstake-changes t-body-sm">
          <li>{{ $t('staking.stopNoMoreRewards') }}</li>
          <li>{{ $t('staking.stopVoteEnds') }}</li>
          <li>{{ $t('staking.stopStakeAgain') }}</li>
        </ul>
      </template>
    </v-card-text>
    <v-card-actions class="unstake-actions glass-actions pt-0" v-if="drepBlocked">
      <GButton tier="primary" data-test="unstake-set-vote" @click="goToGovernance()">
        {{ $t('staking.voteSet') }}
      </GButton>
    </v-card-actions>
    <v-card-actions class="justify-center text-center pt-0" v-if="account && tx && !drepBlocked">
      <v-form ref="form" v-model="valid" style="width: 100%">
        <v-row no-gutters >
          <v-col cols="12" class="pt-6" style="display: flex; justify-content: space-evenly;">
            <!-- Transaction Authentication Section -->
            <TransactionAuthSection
              :wallet-type="loggedWallet?.type"
              :is-prf-wallet="isPrfWallet"
              :is-signed="isSubmit"
              :loading="loading"
              :password="spendingPassword"
              @update:password="spendingPassword = $event"
              :password-label="t('wallet.spendingPassword')"
              :password-rules="passwordRules"
              :submit-text="$t('staking.submitTransaction')"
              submit-color="error"
              :submit-elevation="0"
              :submit-outlined="true"
              :show-bt-toggle="isBTSupported"
              :is-b-t="isBT"
              @update:isBT="isBT = $event"
              :usb-text="t('staking.usb')"
              :bluetooth-text="t('staking.bluetooth')"
              @passkey-success="handlePassKeyAuthSuccess"
              @passkey-error="handlePassKeyAuthError"
              @autofill-success="handlePassKeySuccess"
              @autofill-error="handlePassKeyError"
              @submit="signUnStakeTx"
              @enter="signUnStakeTx"
              @password-field-ref="setPasswordFieldRef"
              button-style="width: 295px; max-width: 100%"
            />
            <!-- Hide action button for PRF wallets (handled above), show for password/hardware wallets -->
            <v-btn
              v-if="!isPrfWallet && isSubmit"
              color="error"
              variant="outlined"
              elevation="0"
              @click="signUnStakeTx"
              height="40"
              :disabled="loading || !valid"
              :loading="loading"
              class="mx-2"
              style="margin-bottom: 1px"
            >
              {{ $t('staking.submitTransaction') }}
            </v-btn>
            <v-btn
              v-else-if="!isPrfWallet && !isSubmit"
              color="error"
              variant="outlined"
              elevation="0"
              @click="signUnStakeTx"
              height="40"
              :disabled="loading || !valid"
              :loading="loading"
              class="mx-2"
              style="margin-bottom: 1px"
            >
              {{ $t('staking.signAndUnstake') }}
            </v-btn>
          </v-col>
        </v-row>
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
import { useTransactionSigning } from '@/shared/composables/useTransactionSigning';
import { computed, ref, toRefs, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import TransactionAuthSection from '@/shared/components/TransactionAuthSection.vue';
import filters from '@/shared/utils/filters';
import { Cardano } from '@cardano-sdk/core';
import { WalletType, Blockchain } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import { clearWithdrawableAmount } from '@/shared/utils/autoWithdraw';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useRouter } from 'vue-router';
import '@/shared/styles/glass-actions.css';
import GButton from '@/shared/components/GButton/GButton.vue';

const { t } = useTranslation();

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false,
  },
  tx: {
    type: Object as () => Cardano.Tx,
    required: false,
    default: undefined,
  }
});

const emit = defineEmits(['close', 'submitted']);
const router = useRouter();

const { loggedWallet, account } = toRefs(walletStore);
const { epochParams } = toRefs(networkStore);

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
  active: () => props.isOpen,
  tx: txRef,
  successMessageKey: 'staking.unstakeTxSubmitted',
  // Unstake sweeps outstanding rewards — zero the local balance so a second
  // withdrawal/send before the next account sync doesn't re-attach it (issue 941)
  onSuccess: () => {
    clearWithdrawableAmount();
    emit('submitted');
  },
  onClose: () => emit('close'),
});

const form = ref<{ validate: () => Promise<{ valid: boolean }>; resetValidation: () => void } | null>(null);

// Conway blocker (issue 951): with pending rewards and no DRep delegation the
// unstake tx cannot succeed (dereg needs a zero reward balance, withdrawal
// needs a DRep) — show the Governance CTA instead of the sign form
const drepBlocked = computed(() =>
  loggedWallet.value?.chain === Blockchain.CARDANO &&
  !account.value?.drep_id &&
  Number(account.value?.withdrawable_amount || 0) > 0,
);

const withdrawals = computed(() => {
  let withdrawalsAmount = 0;
  if (props.tx?.body?.withdrawals) {
    props.tx.body.withdrawals.forEach((withdrawal: Cardano.Withdrawal) => {
      if (withdrawal.stakeAddress === loggedWallet.value?.stakeAddress) {
        withdrawalsAmount += Number(withdrawal.quantity.toString());
      }
    });
  }
  return withdrawalsAmount;
});

const depositFee = computed(() => {
  const hasDeregistrationCert = props.tx?.body?.certificates?.some(
    cert => cert.__typename === Cardano.CertificateType.StakeDeregistration ||
      cert.__typename === Cardano.CertificateType.Unregistration
  );

  if (hasDeregistrationCert) {
    return epochParams.value.stakeKeyDeposit;
  }

  return 0;
});

function goToGovernance(): void {
  emit('close');
  void router.push({ name: 'governanceMe' });
}

const signUnStakeTx = async () => {
  await handleSign(form.value || undefined);
};

watch(() => props.isOpen, (val) => {
  if (val) {
    resetState();
    if (form.value) {
      form.value.resetValidation();
    }
  }
});
</script>
<style scoped>
.unstake-body { min-width: 0; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: var(--g-s-4); text-align: left; }
.unstake-note { display: flex; gap: var(--g-s-3); align-items: flex-start; padding: var(--g-s-3) var(--g-s-4); border-radius: var(--g-r-in, var(--g-r-control)); background: var(--g-warning-fill); border: 1px solid var(--g-warning-line); font-size: 13px; color: var(--g-text-2); }
.unstake-note strong { color: var(--g-text-1); font-weight: 600; }
.unstake-note-icon { color: var(--g-warning); flex: none; }
.unstake-steps { list-style: none; margin: 0; padding: 0; display: flex; gap: var(--g-s-4); flex-wrap: wrap; font-size: 13px; color: var(--g-text-2); }
.unstake-step { display: inline-flex; align-items: center; gap: var(--g-s-2); }
.unstake-step--on { color: var(--g-text-1); }
.unstake-step-n { width: 20px; height: 20px; border-radius: var(--g-r-pill); display: inline-grid; place-items: center; font-size: 11px; font-weight: 600; border: 1px solid var(--g-hairline-2); }
.unstake-step--on .unstake-step-n { background: var(--g-accent); border-color: var(--g-accent); color: var(--g-on-accent); }
.unstake-receipt { border-radius: var(--g-r-in, var(--g-r-control)); padding: var(--g-s-2) var(--g-s-4); display: flex; flex-direction: column; }
.unstake-row { display: flex; justify-content: space-between; align-items: baseline; gap: var(--g-s-4); padding: var(--g-s-2) 0; border-bottom: 1px solid var(--g-hairline-1); }
.unstake-row:last-child { border-bottom: 0; }
.unstake-k { font-size: 14px; color: var(--g-text-2); }
.unstake-v { min-width: 0; flex-shrink: 0; max-width: 60%; font-size: 14px; color: var(--g-text-1); text-align: right; }
.unstake-row--total .unstake-k { color: var(--g-text-1); font-weight: 500; }
.unstake-row--total .unstake-v { min-width: 0; flex-shrink: 0; max-width: 60%; font-size: 18px; font-weight: 600; }
.unstake-changes { margin: 0; padding-left: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-1); }
.unstake-actions { justify-content: flex-end; }
</style>
