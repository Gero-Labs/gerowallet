<template>
  <!-- CIP-103 batch, popup fallback (issue 1108): the same review as the side panel
       (BatchTxReview), one approval for every transaction. Software wallets only: the worker
       refuses a batch for a hardware wallet before this window opens. -->
  <v-form ref="form" v-model="valid" class="fill-height" @submit.prevent>
    <PopupHeader :title="t('signTxs.title')" :show-website="!(route.query['website'] === 'undefined' || Object.keys(route.query).length === 0)">
      <v-card-text class="sign-txs-body pa-0" style="flex: 1 1 auto; overflow-y: auto; max-height: 100%; height: 0;" tabindex="0" role="region" :aria-label="t('signTxs.title')">
        <EmbeddedSiteWarning class="mb-2" :embedded-in="request?.embeddedIn" />
        <BatchTxReview
          v-if="txCbors.length > 0"
          :tx-cbors="txCbors"
          :website="website"
          :token-info="tokenInfo"
          @update:blocked="(value: boolean) => { blocked = value; }"
        />
      </v-card-text>
      <v-card-actions class="sign-txs-controls justify-center pa-0 pt-2">
        <div class="flex-grow-1">
          <v-row>
            <v-col v-if="!softwareWallet" cols="12">
              <p class="text-caption text-center error--text" data-testid="sign-txs-hardware">{{ $t('signTxs.hardwareUnsupported') }}</p>
            </v-col>
            <v-col v-else-if="needsPassword" cols="12">
              <PassKeyPasswordField
                :model-value="spendingPassword"
                outlined
                dense
                hide-details="auto"
                :placeholder="t('navigation.typeYourSpendingPassword')"
                :rules="[rules.required()]"
                required
                class="w-100"
                @update:model-value="spendingPassword = $event"
                @enter="sign()"
              />
            </v-col>
            <v-col v-else-if="isPrfWallet" cols="12" class="pt-3 pb-0">
              <PassKeyAuthButton
                :disabled="signing || blocked"
                block
                class="mb-2"
                @success="onPassKeySuccess"
                @error="onPassKeyError"
              />
            </v-col>
            <v-col :cols="softwareWallet && !isPrfWallet ? 6 : 12">
              <v-btn block variant="outlined" color="error" class="capitalize" :disabled="signing" data-testid="sign-txs-decline" @click="decline()">
                {{ $t('wallet.decline') }}
              </v-btn>
            </v-col>
            <v-col v-if="softwareWallet && !isPrfWallet" cols="6">
              <v-btn
                block
                class="geroButton"
                :disabled="blocked || signing || (needsPassword && !spendingPassword)"
                :loading="signing"
                data-testid="sign-txs-sign"
                @click="sign()"
              >
                {{ $t('wallet.sign') }}
              </v-btn>
            </v-col>
          </v-row>
        </div>
      </v-card-actions>
    </PopupHeader>
  </v-form>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, onMounted, ref } from 'vue';
import PopupHeader from '@/popup/modules/components/PopupHeader.vue';
import EmbeddedSiteWarning from '@/shared/components/EmbeddedSiteWarning.vue';
import BatchTxReview from '@/shared/components/BatchTxReview.vue';
import PassKeyPasswordField from '@/shared/components/PassKeyPasswordField.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useApprovalAssetInfo } from '@/shared/composables/useApprovalAssetInfo';
import { useApprovalFreshness, awaitFreshApproval, StaleApprovalError } from '@/shared/composables/useApprovalFreshness';
import { Messaging } from '@/chrome/messaging';
import { TxSignError } from '@/chrome/config';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { signRefusalText } from '@/shared/utils/txErrors';
import { getErrorMessage } from '@/shared/utils/errorHandler';
import rules from '@/utils/rules';
import snackbar from '@/plugins/snackbar';

interface SignTxsRequest {
  data?: { txs?: unknown };
  embeddedIn?: string;
}

const { t } = useTranslation();
const route = getCurrentInstance()!.proxy!.$route;

const valid = ref(false);
const request = ref<SignTxsRequest | null>(null);
const controller = ref<ReturnType<typeof Messaging.createInternalController> | null>(null);
const spendingPassword = ref('');
const signing = ref(false);
const blocked = ref(true);

const website = computed(() => String(route.query['website'] ?? ''));
// The page's `txs`, as the worker re-validated them; only the CBOR is used here.
const txCbors = computed<string[]>(() => {
  const txs = request.value?.data?.txs;
  return Array.isArray(txs) ? txs.map((item) => String((item as { tx?: unknown })?.tx ?? '')) : [];
});
const tokenInfo = useApprovalAssetInfo(() => walletStore);

const loggedWallet = computed(() => walletStore.loggedWallet);
const softwareWallet = computed(() => loggedWallet.value?.type === WalletType.Normal || loggedWallet.value?.type === WalletType.Google);
const isPrfWallet = computed(() => loggedWallet.value?.encryptionMethod === 'prf');
const isMpcWallet = computed(() => loggedWallet.value?.encryptionMethod === 'mpc');
const needsPassword = computed(() => softwareWallet.value && !isPrfWallet.value && !isMpcWallet.value);

const approval = useApprovalFreshness(
  () => [request.value, loggedWallet.value?.id, loggedWallet.value?.network, loggedWallet.value?.encryptionMethod],
  () => !!request.value && !!loggedWallet.value && !walletStore.isLocked,
);

async function decline() {
  approval.invalidate();
  await controller.value?.returnData({ data: undefined, error: TxSignError.UserDeclined });
  window.close();
}

function sign(privateKeyBytes?: Uint8Array) {
  return approval.run(async () => {
    const approvalCurrent = approval.capture();
    if (!approvalCurrent() || blocked.value || !softwareWallet.value) return;
    if (needsPassword.value && !spendingPassword.value) return;
    signing.value = true;
    try {
      const result = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.SIGN_TXS,
        data: {
          txCbors: txCbors.value,
          password: spendingPassword.value,
          ...(privateKeyBytes ? { privateKeyBytes: Array.from(privateKeyBytes) } : {}),
        },
      })), approvalCurrent) as { data: { witnesses?: string[]; error?: string } };
      if (result.data.error) throw new Error(result.data.error);
      await awaitFreshApproval(async () => (controller.value?.returnData({ data: result.data.witnesses, error: undefined })), approvalCurrent);
      trackUsage({ type: 'feature_done', subject: 'dapp_sign' });
      spendingPassword.value = '';
      window.close();
    } catch (error) {
      if (error instanceof StaleApprovalError) return;
      snackbar.setError(signRefusalText(getErrorMessage(error)) || getErrorMessage(error) || t('wallet.signFailed'));
    } finally {
      privateKeyBytes?.fill(0);
      signing.value = false;
    }
  });
}

function onPassKeySuccess(bytes: Uint8Array) {
  void sign(bytes);
}

function onPassKeyError(error: Error) {
  snackbar.setError(error.message || t('security.passKeyAuthFailed'));
}

onMounted(async () => {
  trackUsage({ type: 'feature_open', subject: 'dapp_sign' });
  // Opened only as a standalone popup window (routeDappSignPrompt in background.ts).
  controller.value = Messaging.createInternalController();
  request.value = await controller.value.requestData() as SignTxsRequest;
  document.title = `${t('navigation.geroDashboard')} | ${t('signTxs.title')}`;
});
</script>
