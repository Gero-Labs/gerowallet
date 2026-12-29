<template>
  <v-card flat class="summary-step transparent">
    <TransactionDetailsCard
      v-if="tx"
      :outputs="outputRows"
      :withdrawal="withdrawalRow"
      :totals="totals"
      :risk-badge="txRiskBadge"
      :risk-loading="loading"
      :risk-reasons="riskReasons"
      :cbor-hex="getCborHex()"
      class="mb-3"
    />
    <!-- A sweep's stages, in a drawer beside the dialog so the details above never scroll. -->
    <DialogDrawer :open="!!tx && steps > 1 && active" :label="t('send.sweepHowItGoesOut')">
      <SweepTimeline
        v-if="tx && steps > 1"
        :steps="steps"
        :utxo-count="utxoCount"
        :merge-fee="mergeFeeAda"
        :payment-fee="paymentFeeAda"
      />
    </DialogDrawer>
  </v-card>
</template>
<script setup lang="ts">
import { toRefs, computed, nextTick, ref, shallowRef, watch } from 'vue';
import { DappScore } from '@/models/cardano-shield-types';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import cardanoShieldApi from '@/api/cardano-shield-api';
import { Cardano } from '@cardano-sdk/core';
import { serializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import filters from '@/shared/utils/filters';
import TransactionDetailsCard, {
  type TxOutputKind,
  type TxDetailsOutput,
  type TxDetailsWithdrawal,
  type TxDetailsTotals,
  type TxDetailsRiskBadge,
} from '@/shared/components/TransactionDetailsCard.vue';
import SweepTimeline from './sweep/SweepTimeline.vue';
import DialogDrawer from '@/shared/dialogs/DialogDrawer.vue';
import { ownOutputPositions, shieldReasons } from '@/shared/utils/shieldScan';
import { useTranslation } from '@/shared/composables/useTranslation';
// The timeline shows each stage's fee on its own, symbol included (the details card adds
// the unit to its figures itself, hence the symbol-less formatAda below).
import { formatAda as formatAdaWithSymbol } from '@/shared/utils/format';

import type { SendRecipient } from '@/models/send-flow.types';

interface Props {
  recipients: SendRecipient[];
  txData?: Cardano.Tx;
  active?: boolean;
  /** Fees of the merges a sweep sends before this payment, in lovelace: the user pays them too. */
  additionalFeeLovelace?: number;
  /** Transactions this send goes out as. Above 1, a sweep's merges go first. */
  steps?: number;
  /** UTxOs a sweep spends in all, for the timeline's explanation of the merges. */
  utxoCount?: number;
}

const props = withDefaults(defineProps<Props>(), { active: true, additionalFeeLovelace: 0, steps: 1, utxoCount: 0 });
const { t } = useTranslation();
defineExpose({ isReadyFor });

const loading = ref<boolean>(false);
const tx = computed(() => props.txData);
const renderedTx = shallowRef<Cardano.Tx>();
const renderedCbor = ref('');
const renderedContext = ref('');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const risks = ref<any>({ score: undefined });

const { loggedWallet } = toRefs(walletStore);

// Own-address classification mirrors DAppOverlay's signTx summary so a
// self-send renders as an internal transfer here exactly like it does in the
// sidepanel signing card (change/self outputs never count as "sending").
const changeAddresses = computed<Set<string>>(() => {
  const set = new Set<string>();
  const k = walletStore.keys;
  if (k?.change) for (const p of k.change) { if (p.address) set.add(p.address); }
  return set;
});

const paymentAddresses = computed<Set<string>>(() => {
  const set = new Set<string>();
  const k = walletStore.keys;
  if (k?.payment) for (const p of k.payment) { if (p.address) set.add(p.address); }
  // The builder sends change to baseAddress; include it so classification
  // holds even before the key sets have synced to this context.
  const base = loggedWallet.value?.baseAddress;
  if (base) set.add(base);
  return set;
});

function classifyAddress(addr: string): TxOutputKind {
  if (changeAddresses.value.has(addr)) return 'change';
  if (paymentAddresses.value.has(addr)) return 'own';
  return 'external';
}

function truncateAddr(addr: string): string {
  if (!addr) return '';
  if (addr.length <= 20) return addr;
  return addr.slice(0, 8) + '...' + addr.slice(-6);
}

function formatAda(lovelace: bigint | number): string {
  return filters.toCurrency(Number(lovelace), false, 6, '', '', false, 6);
}

const outputRows = computed<TxDetailsOutput[]>(() => {
  if (!tx.value?.body?.outputs) return [];
  return tx.value.body.outputs.map((o) => {
    const addr = String(o.address);
    const coins = BigInt(o.value.coins);
    const assets = o.value.assets;
    const assetCount = assets
      ? (assets instanceof Map ? assets.size : Object.keys(assets).length)
      : 0;
    return {
      kind: classifyAddress(addr),
      truncatedAddress: truncateAddr(addr),
      fullAddress: addr,
      ada: formatAda(coins),
      assetCount,
    };
  });
});

const feeAda = computed(() => {
  if (!tx.value?.body?.fee) return '0';
  return formatAda(Number(tx.value.body.fee) + props.additionalFeeLovelace);
});

const mergeFeeAda = computed(() => formatAdaWithSymbol(props.additionalFeeLovelace));
const paymentFeeAda = computed(() => formatAdaWithSymbol(tx.value?.body?.fee ? Number(tx.value.body.fee) : 0));

// Only lovelace leaving the wallet counts as "sending" — change and
// self-payments are excluded, matching the sidepanel signing summary.
const totalSendingLovelace = computed<bigint>(() => {
  if (!tx.value?.body?.outputs) return 0n;
  let sum = 0n;
  for (const o of tx.value.body.outputs) {
    if (classifyAddress(String(o.address)) === 'external') {
      sum += BigInt(o.value.coins);
    }
  }
  return sum;
});

// Internal transfer = every output stays in this wallet (self-send).
const isInternalTransfer = computed<boolean>(() => {
  const outs = tx.value?.body?.outputs;
  if (!outs || outs.length === 0) return false;
  return outs.every((o) => classifyAddress(String(o.address)) !== 'external');
});

const withdrawnRewardsLovelace = computed<bigint>(() => {
  const ws = tx.value?.body?.withdrawals;
  if (!ws || ws.length === 0) return 0n;
  return ws.reduce<bigint>((acc, w) => acc + BigInt(w.quantity), 0n);
});

const withdrawalRow = computed<TxDetailsWithdrawal | null>(() => {
  const v = withdrawnRewardsLovelace.value;
  if (v <= 0n) return null;
  const ws = tx.value?.body?.withdrawals;
  const stake = ws?.[0]?.stakeAddress ? String(ws[0].stakeAddress) : '';
  return { truncatedStakeAddress: truncateAddr(stake), ada: formatAda(v) };
});

const totals = computed<TxDetailsTotals>(() => {
  const fee = tx.value?.body?.fee ? BigInt(tx.value.body.fee) + BigInt(props.additionalFeeLovelace) : 0n;
  const net = totalSendingLovelace.value + fee - withdrawnRewardsLovelace.value;
  return {
    totalSendingAda: formatAda(totalSendingLovelace.value),
    feeAda: feeAda.value,
    withdrawalAda: withdrawnRewardsLovelace.value > 0n ? formatAda(withdrawnRewardsLovelace.value) : undefined,
    youPayAda: formatAda(net < 0n ? 0n : net),
    isInternal: isInternalTransfer.value,
  };
});

const txRiskBadge = computed<TxDetailsRiskBadge | null>(() => {
  if (!risks.value || risks.value.score === undefined) return null;
  const score = risks.value.score as unknown;
  const scoreStr = String(score ?? '').toLowerCase();
  const isHigh = score === DappScore.high || scoreStr === 'high' || score === 2;
  const isMedium = score === DappScore.medium || scoreStr === 'medium' || score === 1;
  const isLow = score === DappScore.low || scoreStr === 'low' || score === 0;
  if (isHigh) return { color: 'var(--g-risk-high)', icon: 'mdi-shield-alert', label: 'high' };
  if (isMedium) return { color: 'var(--g-risk-medium)', icon: 'mdi-shield-half-full', label: 'medium' };
  if (isLow) return { color: 'var(--g-risk-low)', icon: 'mdi-shield-check', label: 'low' };
  return { color: 'var(--g-text-muted)', icon: 'mdi-shield-outline', label: 'unverified' };
});

const riskReasons = computed(() => shieldReasons(risks.value));

const primaryRecipientAddress = computed(() =>
  props.recipients[0]?.resolvedAddress ?? props.recipients[0]?.address ?? ''
);
const changeAddress = computed(() => loggedWallet.value?.baseAddress);
const walletContext = computed(() => JSON.stringify([
  loggedWallet.value?.id, loggedWallet.value?.chain, loggedWallet.value?.network,
  changeAddress.value, walletStore.isLocked,
]));

const getCborHex = (): string => {
  if (!tx.value) return '';
  try {
    return serializeCardanoJsSdkTx(tx.value);
  } catch (error) {
    console.error('Error serializing transaction to CBOR:', error);
    return '';
  }
};

// Check the bytes again at authorization time, including mutations of SDK
// objects marked raw (which cannot trigger a Vue watcher or render).
function isReadyFor(candidate: Cardano.Tx | undefined): boolean {
  return props.active && !walletStore.isLocked && !!candidate &&
    candidate === tx.value && candidate === renderedTx.value &&
    walletContext.value === renderedContext.value && !!renderedCbor.value &&
    getCborHex() === renderedCbor.value;
}

// Native stepper windows mount lazily. Derive the details from the input on
// mount, rather than relying on a parent calling a ref before this exists.
watch(
  [() => props.active, tx, walletContext, primaryRecipientAddress],
  async (_, __, onCleanup) => {
    renderedTx.value = undefined;
    renderedCbor.value = '';
    renderedContext.value = '';
    risks.value = { score: undefined };
    loading.value = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    });

    if (!props.active || !tx.value || walletStore.isLocked) return;
    const candidate = tx.value;
    const cborHex = getCborHex();
    const context = walletContext.value;
    if (!cborHex) return;
    const current = () => !cancelled && props.active && candidate === tx.value &&
      context === walletContext.value && cborHex === getCborHex();

    // Details must have reached the DOM before any approval path can start.
    // The optional risk service does not block review or signing.
    await nextTick();
    if (!current()) return;
    renderedTx.value = candidate;
    renderedCbor.value = cborHex;
    renderedContext.value = context;

    const w = loggedWallet.value;
    if (w?.chain !== Blockchain.CARDANO || w?.network !== Network.MAINNET) {
      risks.value = { addressRisk: 'unknown' };
      return;
    }
    loading.value = true;
    try {
      const result = await Promise.race([
        cardanoShieldApi.scanTx({
          cborHex,
          toAddress: primaryRecipientAddress.value,
          fromAddress: changeAddress.value,
          url: 'https://gerowallet.io',
          ownOutputs: ownOutputPositions(outputRows.value.map((o) => ({ isOwn: o.kind !== 'external' }))),
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Cardano Shield scan timeout')), 5000);
        }),
      ]);
      if (current()) risks.value = result;
    } catch (e) {
      if (current()) {
        console.warn('Cardano Shield scan failed or timed out:', e);
        risks.value = { addressRisk: 'unknown' };
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (current()) loading.value = false;
    }
  },
  { immediate: true, deep: true, flush: 'sync' },
);
</script>

<style scoped>
/* App.vue paints every v-card's background and wins over `transparent`, so this card
   shows as a panel behind the details and the timeline: inset them from its edges. */
.summary-step {
  padding: var(--g-s-2) var(--g-s-3);
}
</style>
