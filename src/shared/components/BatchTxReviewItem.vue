<template>
  <!-- One transaction of a CIP-103 batch (issue 1108), reviewed exactly as a single signTx is:
       the decoded summary, every non-output effect with its acknowledgements, the decode-failed,
       high-risk and expired banners, and the flow diagram. Emits `blocked` while any of them
       holds, so the host's one Sign button signs only a batch whose every transaction is clear. -->
  <section class="batch-tx-item" :aria-label="$t('signTxs.itemLabel', { n: index + 1, total })" data-test="batch-tx-item">
    <h4 class="batch-tx-item__title t-label mb-2">{{ $t('signTxs.itemLabel', { n: index + 1, total }) }}</h4>
    <p v-if="chained.length > 0" class="batch-tx-item__chained t-caption mb-2" data-test="batch-tx-chained">
      {{ $t('signTxs.spendsEarlier') }}
    </p>

    <TransactionDetailsCard
      v-if="cardProps"
      :outputs="cardProps.outputs"
      :withdrawal="cardProps.withdrawal"
      :totals="cardProps.totals"
      :risk-badge="riskBadge"
      :risk-loading="riskLoading"
      :risk-reasons="riskReasons"
      :cbor-hex="txCbor"
      class="mb-3"
    />

    <TxApprovalIntents
      v-if="summary"
      :summary="summary"
      v-model:network-ack="networkAck"
      v-model:foreign-value-ack="foreignValueAck"
      v-model:market-ack="marketAck"
      v-model:inputs-misreported-ack="inputsMisreportedAck"
      :inputs-misreported="inputsMisreported"
      :primary-color="primaryColor"
    />

    <div v-if="decodeFailed" class="batch-tx-item__banner mb-3" data-test="batch-tx-decode-failed">
      <v-icon color="error" size="20" class="mr-2">mdi-alert-octagon-outline</v-icon>
      <div>
        <div class="batch-tx-item__banner-title">{{ $t('signTx.decodeFailedTitle') }}</div>
        <div class="batch-tx-item__banner-body">{{ $t('signTx.decodeFailedBody') }}</div>
        <v-checkbox v-model="decodeFailedAck" color="error" hide-details density="compact" class="mt-2" :label="$t('signTx.decodeFailedAck')" />
      </div>
    </div>

    <div v-if="shieldBadge?.label === 'high'" class="batch-tx-item__banner mb-3" data-test="batch-tx-high-risk">
      <v-icon color="error" size="20" class="mr-2">mdi-shield-alert-outline</v-icon>
      <div>
        <div class="batch-tx-item__banner-title">{{ $t('signTx.highRiskTitle') }}</div>
        <div class="batch-tx-item__banner-body">{{ $t(highRiskBannerKey(riskReasons)) }}</div>
        <v-checkbox v-model="highRiskAck" color="error" hide-details density="compact" class="mt-2" :label="$t('signTx.highRiskAck')" />
      </div>
    </div>

    <div v-if="expired" class="batch-tx-item__banner mb-3" data-test="batch-tx-expired">
      <v-icon color="error" size="20" class="mr-2">mdi-clock-alert-outline</v-icon>
      <div>
        <div class="batch-tx-item__banner-title">{{ $t('signTx.expiredTitle') }}</div>
        <div class="batch-tx-item__banner-body">{{ $t('signTx.expiredBody') }}</div>
      </div>
    </div>

    <TxApprovalFlow
      class="mb-3"
      :tx="summary ? tx : null"
      :own-addresses="ownAddresses"
      :own-utxos="provenOwnUtxos"
      :deposits="deposits"
      :token-info="tokenInfo"
      :currency-symbol="currencySymbol"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Cardano } from '@cardano-sdk/core';
import TransactionDetailsCard from '@/shared/components/TransactionDetailsCard.vue';
import TxApprovalIntents from '@/shared/components/TxApprovalIntents.vue';
import TxApprovalFlow from '@/shared/components/TxApprovalFlow.vue';
import {
  approvalContextFromKeys,
  approvalDepositsFrom,
  approvalMarketContext,
  buildTxApprovalSummary,
  toTransactionDetailsCardProps,
  type TxApprovalSummary,
} from '@/shared/utils/txApprovalSummary';
import { approvalRisk, approvalRiskBadge } from '@/shared/utils/approvalRisk';
import { shieldRiskBadge } from '@/shared/utils/approvalCues';
import { highRiskBannerKey, ownOutputPositions, shieldReasons } from '@/shared/utils/shieldScan';
import { useProvenApprovalUtxos } from '@/shared/composables/useProvenApprovalUtxos';
import WalletStore from '@/stores/walletStore';
import { networkStore, isBitcoinTip } from '@/stores/networkStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { Blockchain, Network } from '@/models/types';
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
import cardanoShieldApi from '@/api/cardano-shield-api';
import type { TxScanResponse } from '@/models/cardano-shield-types';
import { debugLog } from '@/utils/debug';

interface Props {
  /** This transaction's CBOR, as the worker will sign it */
  txCbor: string;
  /** Decoded from that CBOR; null when it did not decode */
  tx: Cardano.Tx | null;
  index: number;
  total: number;
  /** Outputs earlier transactions of the batch pay to the wallet (chainedOwnUtxos) */
  chained: readonly Cardano.Utxo[];
  /** The batch as transaction records, so an output an earlier transaction creates is proven from it */
  batchRecords: readonly { tx_hash: string; cbor: string }[];
  /** The requesting site, for the Cardano Shield scan */
  website: string;
  tokenInfo: (unit: string) => { name: string; decimals: number };
  primaryColor?: string;
}

const props = defineProps<Props>();
const emit = defineEmits<{ (e: 'update:blocked', blocked: boolean): void }>();

const loggedWallet = computed(() => WalletStore.state.loggedWallet);
const currencySymbol = computed(() => networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network));

// The wallet's UTxOs, its collateral, and what earlier transactions of the batch pay it. The
// chained ones are proven from the batch's own CBOR (batchRecords), like any other claim.
const claimedOwnUtxos = computed<readonly Cardano.Utxo[]>(() => {
  const collateral = WalletStore.state.collateral;
  return [...(WalletStore.state.utxos ?? []) as Cardano.Utxo[], ...(collateral ? [collateral] : []), ...props.chained];
});
const { ownUtxos: provenOwnUtxos, misreported: inputsMisreported } = useProvenApprovalUtxos(
  computed(() => props.tx),
  claimedOwnUtxos,
  computed(() => loggedWallet.value?.network),
  () => [...(WalletStore.state.transactions as unknown[] ?? []), ...props.batchRecords],
);

const deposits = computed(() => approvalDepositsFrom(networkStore.epochParams));
const summary = computed<TxApprovalSummary | null>(() => {
  const tx = props.tx;
  if (!tx?.body) return null;
  try {
    const wallet = loggedWallet.value;
    const walletNetworkId = wallet
      ? (wallet.network === Network.MAINNET ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet)
      : null;
    return buildTxApprovalSummary(tx, approvalContextFromKeys(WalletStore.state.keys, walletNetworkId, props.tokenInfo, {
      ownUtxos: provenOwnUtxos.value,
      deposits: deposits.value,
      // A public message is shown only when these bytes hash to the body's commitment.
      txCbor: props.txCbor,
      market: approvalMarketContext(
        WalletStore.state.listedListings,
        wallet ? networks.resolveNftMarketDeployments(wallet.chain, wallet.network) : [],
      ),
    }));
  } catch (error) {
    // The error's name only: a message could quote transaction data.
    debugLog('[BatchTxReviewItem] summary not built:', error instanceof Error ? error.name : typeof error);
    return null;
  }
});
const cardProps = computed(() => (summary.value ? toTransactionDetailsCardProps(summary.value, filters.truncate) : null));

const ownAddresses = computed(() => new Set(
  [...(WalletStore.state.keys?.payment ?? []), ...(WalletStore.state.keys?.change ?? [])]
    .map((key) => key.address)
    .filter((address): address is string => !!address),
));

const decodeFailed = computed(() => !summary.value);
const decodeFailedAck = ref(false);
const networkAck = ref(false);
const foreignValueAck = ref(false);
const marketAck = ref(false);
const inputsMisreportedAck = ref(false);
const highRiskAck = ref(false);

// Expiry, projected from the last tip as the single-transaction screen does (1 slot = 1 s).
const nowMs = ref(Date.now());
let tick: ReturnType<typeof setInterval> | undefined;
onMounted(() => { tick = setInterval(() => { nowMs.value = Date.now(); }, 1000); });
onBeforeUnmount(() => { if (tick) clearInterval(tick); });
const expired = computed(() => {
  const ttlSlot = summary.value?.ttlSlot;
  const tip = networkStore.tip;
  const tipSlot = tip && !isBitcoinTip(tip) ? tip.slot : undefined;
  if (ttlSlot == null || tipSlot == null || tip?.time == null) return false;
  const elapsed = Math.max(0, Math.floor((nowMs.value - Number(tip.time)) / 1000));
  return ttlSlot - (Number(tipSlot) + elapsed) <= 0;
});

// Cardano Shield, per transaction, mainnet only (as the single-transaction screen).
const risk = ref<TxScanResponse | null>(null);
const riskLoading = ref(false);
const shieldBadge = computed(() => (risk.value ? shieldRiskBadge(risk.value.score) : null));
const riskReasons = computed(() => shieldReasons(risk.value));
// What the header shows: Shield's verdict, raised by what the wallet reads in the transaction.
const riskBadge = computed(() => approvalRiskBadge(shieldBadge.value, approvalRisk(summary.value, {
  inputsMisreported: inputsMisreported.value,
  ownUtxos: provenOwnUtxos.value,
  registry: tokenMetadataStore.tokens,
})));
const UNKNOWN_RISK = { score: 'unknown', addressRisk: 'unknown', domainRisk: 'unknown', receivingRisk: false } as unknown as TxScanResponse;
watch(() => props.txCbor, (cborHex) => {
  risk.value = null;
  const wallet = loggedWallet.value;
  if (!cborHex || wallet?.chain !== Blockchain.CARDANO || wallet?.network !== Network.MAINNET) return;
  const fromAddress = wallet.baseAddress || '';
  const toAddress = summary.value?.outputs.find((o) => !o.isOwn)?.address || fromAddress;
  riskLoading.value = true;
  Promise.race([
    cardanoShieldApi.scanTx({ cborHex, toAddress, fromAddress, url: props.website, ownOutputs: ownOutputPositions(summary.value?.outputs) }),
    new Promise<TxScanResponse>((_, reject) => setTimeout(() => reject(new Error('Cardano Shield scan timeout')), 8000)),
  ])
    .then((res) => { risk.value = res || UNKNOWN_RISK; })
    .catch(() => { risk.value = UNKNOWN_RISK; })
    .finally(() => { riskLoading.value = false; });
}, { immediate: true });

// Every gate the single-transaction screen has, for this transaction.
const blocked = computed(() =>
  expired.value
  || (decodeFailed.value && !decodeFailedAck.value)
  || (!!summary.value && (summary.value.bodyNetworkMismatch || summary.value.outputNetworkMismatch) && !networkAck.value)
  || (!!summary.value?.requiresForeignValueAck && !foreignValueAck.value)
  || (!!summary.value?.requiresMarketAck && !marketAck.value)
  || (inputsMisreported.value && !inputsMisreportedAck.value)
  || (shieldBadge.value?.label === 'high' && !highRiskAck.value),
);
watch(blocked, (value) => emit('update:blocked', value), { immediate: true });

defineExpose({ blocked });
</script>

<style scoped lang="scss">
.batch-tx-item {
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}

.batch-tx-item__title {
  color: var(--g-text-2);
}

.batch-tx-item__chained {
  color: var(--g-text-3);
}

.batch-tx-item__banner {
  display: flex;
  align-items: flex-start;
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-error);
}

.batch-tx-item__banner-title {
  font-weight: 600;
  color: var(--g-text-1);
}

.batch-tx-item__banner-body {
  color: var(--g-text-2);
}
</style>
