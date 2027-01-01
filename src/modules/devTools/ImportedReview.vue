<template>
  <div class="import-review mx-auto">
    <div class="d-flex align-center justify-space-between flex-wrap ga-2">
      <GButton compact tier="tertiary" prepend-icon="mdi-arrow-left" :disabled="busy" @click="emit('back')">
        {{ t('common.back') }}
      </GButton>
      <span class="t-caption">{{ wallet?.name }} · {{ wallet?.network }}</span>
    </div>
    <h2 ref="heading" tabindex="-1" class="t-heading ma-0">{{ t('gerovault.spend.build') }}</h2>
    <div class="d-flex align-center justify-space-between ga-2">
      <code class="g-mono">{{ tx.id }}</code>
      <CopyButton :value="tx.id" :label="t('dashboard.transactionId')" small />
    </div>
    <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ t(problem) }}</GNote>
    <template v-if="summary && card">
      <TransactionDetailsCard v-bind="card" :cbor-hex="item.cbor" />
      <TxApprovalIntents :summary="summary" :network-ack="false" v-model:foreign-value-ack="foreignAck"
        v-model:market-ack="marketAck" :inputs-misreported="misreported" :inputs-misreported-ack="false" :blocked="!!problem" />
      <TxApprovalFlow :tx="tx" :own-addresses="addresses" :own-utxos="ownUtxos" :deposits="deposits"
        :token-info="assetInfo" currency-symbol="₳" />
    </template>

    <section v-if="!problem" class="glass-panel d-flex flex-column ga-4 pa-4">
      <template v-if="submitted">
        <GNote tone="success" icon="mdi-check-circle-outline" role="status">{{ t('gerovault.spend.collect.submitted') }}</GNote>
        <div class="d-flex align-center justify-space-between ga-2">
          <code class="g-mono">{{ submitted }}</code>
          <CopyButton :value="submitted" :label="t('dashboard.transactionId')" small />
        </div>
        <GButton tier="primary" block @click="emit('clear')">{{ t('common.done') }}</GButton>
      </template>
      <template v-else>
        <div v-if="signed" class="d-flex flex-column ga-2">
          <GNote tone="success" icon="mdi-check-circle-outline" role="status">{{ t('dev.signed') }}</GNote>
          <p class="t-body ma-0">{{ t('dev.shareHint') }}</p>
          <div class="d-flex align-center flex-wrap ga-3">
            <CopyButton :value="signed" :title="t('dev.copyTx')" small />
            <CopyButton :value="witnesses" :title="t('dev.copyWitness')" small />
            <GButton compact prepend-icon="mdi-download-outline" @click="download">{{ t('tax.export.download') }}</GButton>
          </div>
        </div>
        <GNote v-if="failure" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ failure }}</GNote>
        <GNote v-if="uncertain" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ t('dev.uncertain') }}</GNote>
        <template v-else-if="confirming">
          <GNote icon="mdi-alert-outline">{{ t('dev.sendWarning', { network: wallet?.network }) }}</GNote>
          <GSlideConfirm data-test="broadcast" :label="t('slideConfirm.send')" :state="submitting ? 'pending' : 'idle'"
            :pending-label="t('slideConfirm.sending')" :disabled="busy || !ready" @confirm="broadcast" />
          <GButton tier="tertiary" compact :disabled="busy" @click="confirming = false">{{ t('common.cancel') }}</GButton>
        </template>
        <GNote v-else-if="wallet?.type === WalletType.Watch" tone="info" icon="mdi-eye-outline">{{ t('dev.readOnly') }}</GNote>
        <template v-else>
          <GNote icon="mdi-alert-outline">{{ t('dev.reviewHint') }}</GNote>
          <v-checkbox v-model="checked" class="review-check" density="compact" hide-details color="primary"
            :disabled="busy || !warningsAccepted" :label="t('dev.checked', { network: wallet?.network })" />
          <GNote v-if="marketOnly" tone="info" icon="mdi-storefront-outline" data-test="market-only">{{ t('nftMarket.error.signFromMarket') }}</GNote>
          <GNote v-else-if="requiresRemoteForSend && !signed" tone="info">{{ t('crossDevice.settings.policyRequireHint') }}</GNote>
          <v-form v-else-if="!signed && ready" ref="form" class="d-flex flex-column ga-3" @submit.prevent>
            <TransactionAuthSection
              :wallet-type="wallet?.type" :is-prf-wallet="isPrfWallet" :is-signed="false" :loading="busy"
              v-model:password="spendingPassword" :password-label="t('wallet.spendingPassword')" :password-rules="passwordRules"
              :submit-text="t('common.sign')" :passkey-text="t('dev.signOnly')" :show-bt-toggle="isBTSupported"
              :is-b-t="isBT" @update:isBT="isBT = $event" :usb-text="t('dashboard.usb')" :bluetooth-text="t('dashboard.bluetooth')"
              @passkey-success="handlePassKeyAuthSuccess" @passkey-error="handlePassKeyAuthError"
              @autofill-error="handlePassKeyError" @password-field-ref="setPasswordFieldRef" @submit="sign"
            />
            <GButton v-if="!isPrfWallet" type="button" tier="primary" block prepend-icon="mdi-draw-pen"
              data-test="sign-import" :disabled="busy" :loading="loading || merging" @click="sign">
              {{ t('dev.signOnly') }}
            </GButton>
          </v-form>
          <GButton v-if="signed || tx.witness.signatures.size" :tier="signed ? 'primary' : 'secondary'" block
            data-test="submit-import" append-icon="mdi-arrow-right" :disabled="!ready || busy" @click="confirming = true">
            {{ t('dev.submitSigned') }}
          </GButton>
        </template>
        <KeystoneSignDialog :is-open="overlay" :keystone-type="keystoneType" :keystone-cbor="keystoneCbor"
          @close="resetState" @scan="onKeystoneScan" @error="onKeystoneError" @progress="onKeystoneProgress" />
      </template>
    </section>
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { fromHex } from '@/shared/gerovault/decode/cbor';
import { Cardano } from '@cardano-sdk/core';
import { useTranslation } from '@/shared/composables/useTranslation';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import { Blockchain, Network, WalletType } from '@/models/types';
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { friendlyTxError } from '@/shared/utils/txErrors';
import { submittedTxId, UnconfirmedTxSubmission } from '@/shared/utils/submitTxReceipt';
import { useTransactionSigning, type SigningForm } from '@/shared/composables/useTransactionSigning';
import { useProvenApprovalUtxos } from '@/shared/composables/useProvenApprovalUtxos';
import { approvalContextFromKeys, approvalDepositsFrom, approvalMarketContext, buildTxApprovalSummary, toTransactionDetailsCardProps } from '@/shared/utils/txApprovalSummary';
import TransactionAuthSection from '@/shared/components/TransactionAuthSection.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import TxApprovalFlow from '@/shared/components/TxApprovalFlow.vue';
import TxApprovalIntents from '@/shared/components/TxApprovalIntents.vue';
import TransactionDetailsCard from '@/shared/components/TransactionDetailsCard.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import GSlideConfirm from '@/shared/components/GSlideConfirm/GSlideConfirm.vue';
import { addWitnesses, reviewProblem, type ImportedTransaction } from './transactionImport';

const props = defineProps<{ item: ImportedTransaction; active: boolean }>();
const emit = defineEmits<{ back: []; clear: [] }>();
const { t } = useTranslation();
const heading = ref<HTMLElement>();
onMounted(() => heading.value?.focus());
const wallet = computed(() => walletStore.loggedWallet);
const item = props.item;
const tx = item.tx;
const account = wallet.value?.id;
const network = wallet.value?.network;
const id = network === Network.MAINNET ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet;
const validSession = () => props.active && props.item === item && !walletStore.isLocked && !walletStore.isSyncing &&
  wallet.value?.chain === Blockchain.CARDANO && wallet.value.id === account && wallet.value.network === network;
const refusal = reviewProblem(item, id);
const txRef = shallowRef(tx);
const claims = computed(() => [...(walletStore.utxos as Cardano.Utxo[] ?? []), ...(walletStore.collateral ? [walletStore.collateral] : [])]);
const { ownUtxos, misreported } = useProvenApprovalUtxos(
  computed(() => !refusal && validSession() ? tx : null), claims, computed(() => network), () => walletStore.transactions as unknown[],
);
const deposits = computed(() => approvalDepositsFrom(networkStore.epochParams));
const addresses = computed(() => new Set([...(walletStore.keys?.payment ?? []), ...(walletStore.keys?.change ?? [])]
  .map(k => k.address).filter((a): a is string => !!a)));
const assetInfo = (unit: string) => ({ name: filters.truncate(unit), decimals: 0 });
const summary = computed(() => {
  if (refusal || !validSession()) return null;
  try {
    return buildTxApprovalSummary(tx, approvalContextFromKeys(walletStore.keys, id, assetInfo, {
      ownUtxos: ownUtxos.value, deposits: deposits.value, txCbor: item.cbor,
      market: approvalMarketContext(walletStore.listedListings, networks.resolveNftMarketDeployments(Blockchain.CARDANO, network)),
    }));
  } catch { return null; }
});
const card = computed(() => summary.value && toTransactionDetailsCardProps(summary.value, filters.truncate));
// The worker signs a transaction that creates a listing or spends one of the wallet's own only for
// the market screens (WalletBg.signTx): no signature is offered here, so none is asked for and then
// refused. One that arrives signed can still be submitted, and one with nothing to submit is refused.
const marketOnly = computed(() => !!summary.value && (summary.value.createsListing || summary.value.listedInputs.length > 0));
const problem = computed(() => refusal || (!summary.value ? 'dev.badTransaction'
  : summary.value.bodyNetworkMismatch || summary.value.outputNetworkMismatch ? 'dev.wrongNetwork'
  : misreported.value ? 'dev.misreported'
  : marketOnly.value && !tx.witness.signatures.size ? 'nftMarket.error.signFromMarket' : null));
const checked = ref(false);
const foreignAck = ref(false);
const marketAck = ref(false);
const confirming = ref(false);
const signed = ref('');
const witnesses = ref('');
const failure = ref('');
const submitting = ref(false);
const submitted = ref('');
const merging = ref(false);
const uncertain = ref(false);
const form = ref<SigningForm>();
const warningsAccepted = computed(() => !problem.value && !!summary.value &&
  (!summary.value.requiresMarketAck || marketAck.value) && (!summary.value.requiresForeignValueAck || foreignAck.value));
const ready = computed(() => validSession() && wallet.value?.type !== WalletType.Watch &&
  warningsAccepted.value && checked.value && !submitted.value && !uncertain.value);
watch(warningsAccepted, ok => {
  if (!ok) { checked.value = false; confirming.value = false; }
}, { flush: 'sync' });
let disposed = false;
onScopeDispose(() => { disposed = true; });

const {
  loading, isPrfWallet, spendingPassword, passwordRules, isBTSupported, isBT, handleSign, resetState,
  handlePassKeyAuthSuccess, handlePassKeyAuthError, handlePassKeyError, setPasswordFieldRef, requiresRemoteForSend,
  overlay, keystoneCbor, keystoneType, onKeystoneScan, onKeystoneError, onKeystoneProgress,
} = useTransactionSigning({
  tx: txRef, successMessageKey: 'gerovault.spend.collect.submitted',
  active: () => ready.value && !confirming.value && !signed.value && !merging.value && !disposed,
  beforeSign: async candidate => ready.value && !marketOnly.value && candidate.id === tx.id ? null : t('dev.badTransaction'),
  imported: { cbor: item.cbor, onWitnesses: hex => { void finish(hex); } },
});
const busy = computed(() => loading.value || submitting.value || merging.value || overlay.value);
function sign() {
  if (busy.value || !ready.value || confirming.value || signed.value || requiresRemoteForSend.value || marketOnly.value) return;
  failure.value = '';
  void handleSign(form.value);
}
async function finish(hex: string) {
  if (disposed || !ready.value || merging.value) return;
  merging.value = true;
  try {
    const result = await addWitnesses(item, hex);
    if (disposed || !ready.value) return;
    signed.value = result;
    witnesses.value = hex;
  } catch { failure.value = t('dev.noSignature'); }
  finally { merging.value = false; }
}
async function broadcast() {
  if (disposed || !ready.value || !confirming.value || busy.value || (!signed.value && !tx.witness.signatures.size)) return;
  submitting.value = true;
  failure.value = '';
  try {
    const receipt = await submittedTxId(Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SUBMIT_TX, data: { txCbor: signed.value || item.cbor, utxos: walletStore.utxos },
    }));
    if (receipt.toLowerCase() !== tx.id) throw new UnconfirmedTxSubmission();
    submitted.value = receipt;
  } catch (error) {
    if (error instanceof UnconfirmedTxSubmission) uncertain.value = true;
    else failure.value = friendlyTxError(error);
  } finally {
    confirming.value = false;
    submitting.value = false;
  }
}
function download() {
  const link = document.createElement('a');
  link.download = tx.id + '.cbor';
  link.href = URL.createObjectURL(new Blob([new Uint8Array(fromHex(signed.value))], { type: 'application/cbor' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
</script>

<style scoped>
.import-review { display: grid; max-width: 760px; gap: var(--g-s-4); overflow-wrap: anywhere; }
.import-review > * { min-width: 0; }
</style>
