<template>
  <div class="tx-details">
    <div class="tx-details-header">
      <span class="t-label">
        {{ t('signTx.transactionDetails') }}
      </span>
      <div class="d-flex align-center">
        <v-tooltip location="top" v-if="riskBadge"  content-class="custom-tooltip" max-width="240">
          <template v-slot:activator="{ props: activatorProps }">
            <span
              class="risk-badge"
              :style="{ color: riskBadge.color, borderColor: riskBadge.color }"
              v-bind="activatorProps"

            >
              <v-icon :color="riskBadge.color" size="11" class="mr-1">{{ riskBadge.icon }}</v-icon>
              {{ t(`signTx.risk.${riskBadge.label}`) }}
            </span>
          </template>
          <span>{{ t(riskTooltipKey) }}</span>
        </v-tooltip>
        <v-progress-circular
          v-else-if="riskLoading"
          indeterminate
          size="12"
          width="2"
          color="var(--g-icon-faint)"
        />
        <v-divider class="ml-2 mr-1" vertical />
        <v-tooltip location="top" v-if="cborHex"  content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <span v-bind="activatorProps"  class="ml-1 d-inline-flex">
              <CopyButton x-small :value="cborHex" />
            </span>
          </template>
          <span>{{ t('signTx.copyCbor') }}</span>
        </v-tooltip>
      </div>
    </div>

    <ShieldReasons class="tx-details-reasons" :reasons="riskReasons" />

    <div v-if="totals.isInternal" class="tx-internal-banner">
      <span class="white--text text-caption">{{ t('signTx.internalTransfer') }}</span>
    </div>

    <div class="tx-details-section">
      <template v-for="(out, i) in outputs" :key="'out-' + i">
      <div class="tx-output-row">
        <div class="tx-output-left">
          <v-tooltip location="top"  content-class="custom-tooltip" max-width="260">
            <template v-slot:activator="{ props: activatorProps }">
              <v-icon
                size="14"
                :color="iconColorForKind(out.kind)"
                class="mr-1"
                v-bind="activatorProps"

              >
                {{ iconForKind(out.kind) }}
              </v-icon>
            </template>
            <span>{{ t(tooltipKeyForKind(out.kind)) }}</span>
          </v-tooltip>
          <span class="tx-output-addr g-mono">{{ out.truncatedAddress }}</span>
        </div>
        <div class="tx-output-right">
          <span
            class="text-caption font-weight-medium"
            :style="{ color: iconColorForKind(out.kind) }"
          >{{ out.ada }} {{ unit }}</span>
          <button
            v-if="out.assets?.length"
            type="button"
            class="tx-asset-pill ml-1"
            :aria-expanded="assetsShown(i)"
            :aria-label="assetCountLabel(out.assets.length)"
            data-testid="tx-asset-toggle"
            @click="toggleAssets(i)"
          >
            {{ out.assetPillLabel || `+${out.assets.length}` }}
            <v-icon size="12">{{ assetsShown(i) ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
          </button>
          <span v-else-if="out.assetCount" class="tx-asset-pill ml-1" :title="assetCountLabel(out.assetCount)">
            {{ out.assetPillLabel || `+${out.assetCount}` }}
          </span>
        </div>
      </div>
      <!-- Where the money goes, in full: the shortened form above can be matched by a
           look-alike address, so a payment to someone else is never shown only shortened. -->
      <div
        v-if="out.kind === 'external' && out.fullAddress"
        class="tx-output-full t-caption g-mono"
        data-testid="tx-output-full-address"
      >{{ out.fullAddress }}</div>
      <!-- Every asset, never a capped list: what leaves the wallet starts open, change starts folded. -->
      <ul v-if="out.assets?.length && assetsShown(i)" class="tx-asset-list" data-testid="tx-asset-list">
        <li v-for="asset in out.assets" :key="asset.unit" class="tx-asset-line t-caption">
          <span class="tx-asset-qty g-num">{{ asset.formattedQuantity }}</span>
          <span class="tx-asset-name">
            {{ asset.label }}
            <AssetIdentity :unit="asset.unit" :label="asset.label" />
          </span>
        </li>
      </ul>
      </template>

      <div v-if="withdrawal" class="tx-output-row">
        <div class="tx-output-left">
          <v-tooltip location="top"  content-class="custom-tooltip" max-width="260">
            <template v-slot:activator="{ props: activatorProps }">
              <v-icon size="14" color="success" class="mr-1" v-bind="activatorProps" >
                mdi-cash-refund
              </v-icon>
            </template>
            <span>{{ t('wallet.rewardsWithdrawnTooltip') }}</span>
          </v-tooltip>
          <span class="tx-output-addr g-mono">{{ withdrawal.truncatedStakeAddress }}</span>
        </div>
        <div class="tx-output-right">
          <span class="text-caption font-weight-medium g-num" style="color: var(--g-success);">{{ withdrawal.ada }} {{ unit }}</span>
        </div>
      </div>
    </div>

    <v-divider class="tx-details-divider" />

    <div class="tx-details-section">
      <div v-if="!totals.isInternal" class="tx-summary-row">
        <span class="tx-sum-label">{{ t('signTx.totalSending') }}</span>
        <span class="tx-sum-value g-num">{{ totals.totalSendingAda }} {{ unit }}</span>
      </div>
      <div class="tx-summary-row">
        <span class="tx-sum-label">{{ resolvedFeeLabel }}</span>
        <span class="tx-sum-value g-num">{{ totals.feeAda }} {{ resolvedFeeUnit }}</span>
      </div>
      <div v-if="totals.withdrawalAda" class="tx-summary-row">
        <span class="tx-sum-label">{{ t('wallet.rewardsWithdrawn') }}</span>
        <span class="tx-sum-value g-num" style="color: var(--g-success);">- {{ totals.withdrawalAda }} {{ unit }}</span>
      </div>
      <v-divider
        v-if="!totals.isInternal || totals.withdrawalAda"
        class="tx-details-divider my-1"
      />
      <!-- Sponsored: the cost splits across two wallets, so a single
           "You pay" row would hide who is actually paying the fee. -->
      <template v-if="totals.sponsor">
        <div class="tx-summary-row tx-summary-total">
          <span class="tx-sum-total-label">
            <span class="tx-sum-av">{{ totals.sponsor.senderInitials }}</span>
            {{ t('midnight.sponsor.paysRow', { name: totals.sponsor.senderName }) }}
          </span>
          <span class="tx-sum-total-value g-num">{{ totals.youPayAda }} {{ unit }}</span>
        </div>
        <div class="tx-summary-row tx-summary-total tx-summary-total--small">
          <span class="tx-sum-total-label">
            <span class="tx-sum-av">{{ totals.sponsor.sponsorInitials }}</span>
            {{ t('midnight.sponsor.paysRow', { name: totals.sponsor.sponsorName }) }}
          </span>
          <span class="tx-sum-total-value g-num">{{ totals.feeAda }} {{ resolvedFeeUnit }}</span>
        </div>
      </template>
      <div v-else class="tx-summary-row tx-summary-total">
        <span class="tx-sum-total-label">{{ t('signTx.youPay') }}</span>
        <span class="tx-sum-total-value g-num">{{ totals.youPayAda }} {{ unit }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AssetIdentity from '@/shared/components/AssetIdentity.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import ShieldReasons from '@/shared/components/ShieldReasons.vue';
import { highRiskTextKey, type ShieldReason } from '@/shared/utils/shieldScan';
import { useTranslation } from '@/shared/composables/useTranslation';

const { t, tc } = useTranslation();

export type TxOutputKind = 'external' | 'change' | 'own';

export interface TxDetailsAsset {
  unit: string;
  label: string;
  formattedQuantity: string;
}

export interface TxDetailsOutput {
  kind: TxOutputKind;
  truncatedAddress: string;
  /**
   * The whole address. Shown in full, under the row, for a payment to someone else
   * (`kind: 'external'`): a shortened address alone can hide a look-alike recipient.
   */
  fullAddress?: string;
  ada: string;
  /** Full asset list — enables the per-asset tooltip. */
  assets?: TxDetailsAsset[];
  /** Fallback when caller only has a count, not the full list. */
  assetCount?: number;
  /** Override for the pill label (defaults to `+N`). */
  assetPillLabel?: string;
}

export interface TxDetailsWithdrawal {
  truncatedStakeAddress: string;
  ada: string;
}

export interface TxDetailsTotals {
  totalSendingAda: string;
  feeAda: string;
  /** Non-empty when rewards were pulled into the tx. */
  withdrawalAda?: string;
  youPayAda: string;
  isInternal: boolean;
  /**
   * Set when another wallet pays this transaction's fee. Splits the single
   * "You pay" line into an attributed row per wallet, so the fee is never
   * shown without saying whose it is.
   */
  sponsor?: {
    senderName: string;
    senderInitials: string;
    sponsorName: string;
    sponsorInitials: string;
  };
}

export interface TxDetailsRiskBadge {
  color: string;
  icon: string;
  /** Matches signTx.risk.* i18n keys: low | medium | high | unverified. */
  label: string;
  /** 'gero' when the wallet's own checks found it, not Cardano Shield (approvalRisk.ts). */
  source?: 'gero';
}

const props = withDefaults(defineProps<{
  outputs: TxDetailsOutput[];
  totals: TxDetailsTotals;
  withdrawal?: TxDetailsWithdrawal | null;
  riskBadge?: TxDetailsRiskBadge | null;
  riskLoading?: boolean;
  /** Why Cardano Shield flagged the transaction (`shieldReasons()`), listed under the header. */
  riskReasons?: readonly ShieldReason[];
  /** Raw CBOR for the copy-to-clipboard button. Hidden when empty. */
  cborHex?: string;
  /**
   * Amount unit shown after output/sending/you-pay values. Defaults to the
   * ADA symbol so the Cardano flow is unchanged; Midnight passes NIGHT/tNIGHT.
   */
  unit?: string;
  /**
   * Unit for the network-fee row. Defaults to {@link unit}. Midnight pays fees
   * in DUST while amounts are in NIGHT, so it passes a distinct feeUnit.
   */
  feeUnit?: string;
  /**
   * Label for the network-fee row. Defaults to the Cardano `signTx.networkFee`
   * copy so every existing caller is unchanged; Midnight passes an "estimated"
   * label since the real DUST fee is only known post-auth.
   */
  feeLabel?: string;
}>(), {
  unit: '₳',
  feeUnit: undefined,
  feeLabel: undefined,
});

const riskTooltipKey = computed(() => {
  const badge = props.riskBadge;
  if (badge?.source === 'gero') return `signTx.risk.${badge.label}OwnTooltip`;
  return badge?.label === 'high' ? highRiskTextKey(props.riskReasons) : `signTx.risk.${badge?.label}Tooltip`;
});

/** Fee unit falls back to the amount unit when the caller doesn't split them. */
const resolvedFeeUnit = computed(() => props.feeUnit ?? props.unit);

/** Fee label falls back to the Cardano copy when the caller doesn't override it. */
const resolvedFeeLabel = computed(() => props.feeLabel ?? t('signTx.networkFee'));

const assetCountLabel = (count: number) => tc('signTx.assetCountTooltip', count, { count });

// Outputs the user folded or unfolded, by index; the rest follow their kind.
const assetsToggled = ref<Record<number, boolean>>({});
watch(() => props.outputs.map((out) => `${out.kind}:${out.fullAddress ?? out.truncatedAddress}`).join(), () => { assetsToggled.value = {}; });
const assetsShown = (index: number) => assetsToggled.value[index] ?? props.outputs[index]?.kind === 'external';
const toggleAssets = (index: number) => { assetsToggled.value = { ...assetsToggled.value, [index]: !assetsShown(index) }; };

function iconForKind(kind: TxOutputKind): string {
  if (kind === 'external') return 'mdi-arrow-top-right';
  if (kind === 'change') return 'mdi-keyboard-return';
  return 'mdi-arrow-u-left-bottom';
}

function iconColorForKind(kind: TxOutputKind): string {
  if (kind === 'external') return 'var(--g-error)';
  if (kind === 'change') return 'var(--g-text-3)';
  return 'var(--g-success)';
}

function tooltipKeyForKind(kind: TxOutputKind): string {
  if (kind === 'external') return 'signTx.toRecipientTooltip';
  if (kind === 'change') return 'signTx.changeTooltip';
  return 'signTx.toYouTooltip';
}
</script>

<style scoped lang="scss">
.tx-details {
  @include g-glass-panel(false);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  overflow: hidden;
}

.tx-details-header {
  padding: 8px 12px;
  border-bottom: 1px solid var(--g-hairline-1);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tx-internal-banner {
  padding: 6px 12px;
  background: var(--g-success-fill);
  border-bottom: 1px solid var(--g-success-line);
  text-align: center;
}

.tx-internal-banner .text-caption {
  color: var(--g-success) !important;
  font-weight: 500;
}

.tx-details-section {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tx-details-reasons {
  padding: var(--g-s-2) var(--g-s-3) 0;
}

.tx-details-divider {
  border-color: var(--g-hairline-1) !important;
}

.tx-output-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.tx-output-left {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1;
}

.tx-output-full {
  /* Lines up under the address, past the 14px icon and its 4px gap; breaks anywhere so the
     whole address shows on any width. */
  padding-left: 18px;
  word-break: break-all;
  color: var(--g-text-2);
}

.tx-output-addr {
  font-size: 12px !important;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tx-output-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.tx-asset-pill {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: var(--g-r-control);
  background: var(--g-hairline-1);
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
}

button.tx-asset-pill {
  cursor: pointer;
}

.tx-asset-list {
  list-style: none;
  margin: 0;
  /* Lines up with the full address above. */
  padding: 0 0 0 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tx-asset-line {
  display: flex;
  gap: 6px;
}

.tx-asset-qty {
  font-weight: 600;
  white-space: nowrap;
}

.tx-asset-name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.risk-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: var(--g-r-control);
  border: 1px solid;
  background: transparent;
  height: 20px;
}

.tx-summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

/* Net panel: label left in the muted tone, value right-aligned and tabular so
   digits line up down the column (the specimen's rule for amounts). */
.tx-sum-label { font-size: 12.5px; color: var(--g-text-3); }
.tx-sum-value { font-size: 14px; font-weight: 600; color: var(--g-text-1); text-align: right; }
.tx-sum-total-label { font-size: 13px; font-weight: 600; color: var(--g-text-1); }
.tx-sum-total-value { font-size: 15px; font-weight: 700; color: var(--g-text-1); text-align: right; }

.tx-summary-total {
  margin-top: 2px;
}

.tx-summary-total--small .tx-sum-total-label,
.tx-summary-total--small .tx-sum-total-value {
  font-size: 12px;
  color: var(--g-text-2);
}

.tx-sum-av {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
  font-size: 8px;
  font-weight: 600;
}
</style>
