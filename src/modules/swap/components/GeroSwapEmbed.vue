<template>
  <div class="gero-swap-embed" :class="context ? `gero-swap-embed--${context}` : null">
    <!-- ═══════ MAINTENANCE OVERLAY (feature-flag gate, mirrors SwapSheet.vue) ═══════ -->
    <div v-if="!isSwapEnabled" class="gero-swap-embed__maintenance">
      <v-icon size="56" color="warning">mdi-alert-circle-outline</v-icon>
      <div class="text-h6 mt-3">{{ $t('miniGero.swapMaintenance') }}</div>
    </div>

    <!-- ═══════ NETWORK GUARD: never mount the widget with network=undefined (e.g. Bitcoin,
         preview wallets — toNexusNetwork only resolves mainnet/preprod) ═══════ -->
    <div v-else-if="!network" class="gero-swap-embed__maintenance">
      <v-alert type="info" color="primary" variant="text" border="start" density="compact" class="ma-0">
        {{ $t('miniGero.swapNetworkNotSupported') }}
      </v-alert>
    </div>

    <template v-else>
      <!-- A sale the largest UTxOs one transaction holds cannot cover: the aggregator would
           build a swap too large for any node, so the wallet is merged into itself first. In
           the Swap dialog it opens in a drawer beside it, leaving the widget where it was. -->
      <DialogDrawer :open="!!(mergeLanding || mergeOffered)" :label="mergeDrawerLabel">
        <section class="glass-tier gero-swap-embed__merge" role="status">
          <template v-if="mergeLanding">
            <v-progress-circular indeterminate size="18" width="2" color="var(--g-accent)" aria-hidden="true" />
            <p class="t-caption gero-swap-embed__merge-text">{{ $t('swap.mergeLanding') }}</p>
          </template>
          <template v-else>
            <p class="t-body-sm gero-swap-embed__merge-title">{{ $t('swap.mergeNeededTitle') }}</p>
            <p class="t-caption gero-swap-embed__merge-text">{{ $t('swap.mergeNeededBody', { count: mergeUtxoCount }) }}</p>
            <GButton tier="primary" class="gero-swap-embed__merge-action" @click="mergeOpen = true">{{ $t('swap.mergeFirst') }}</GButton>
          </template>
        </section>
      </DialogDrawer>

      <!-- A token on either side that its issuer is winding down (issue 1780), said in a tooltip
           on that token's button in the widget: it opens when the token is picked and on hover,
           and floats over the widget, so the dialog around it keeps its size. Once buying it is
           over the swap API refuses the swap, so the tooltip offers the way out instead. -->
      <TokenSunsetTooltip
        v-for="side in (hideSunsetNotice ? [] : sunsetSides)"
        :key="side.unit"
        v-model="sunsetTipOpen[side.unit]"
        :sunset="side.sunset"
        :activator="sunsetAnchors[side.unit] ?? null"
      >
        <div v-if="side.unit === buyingWoundDownUnit && canFlipToSell" class="mt-2">
          <GButton tier="secondary" compact data-test="token-sunset-sell-instead" @click="sellWoundDownInstead(side.unit)">
            {{ $t('tokenSunset.sellInstead', { ticker: side.ticker }) }}
          </GButton>
        </div>
      </TokenSunsetTooltip>

      <gero-swap
        ref="geroSwapEl"
        mode="native"
        :network="network"
        :base-url="baseUrl"
        :token-in="resolvedTokenIn"
        :token-out="resolvedTokenOut"
        :locale="widgetLocale"
        :theme="widgetTheme"
      />

      <!-- Keystone QR sign dialog — the SAME component + wiring SwapSheet.vue uses
           (SwapSheet.vue:463-469), driven here by the signer's own keystone refs. -->
      <KeystoneSignDialog
        v-if="keystone.keystoneShow.value"
        :isOpen="keystone.keystoneShow.value"
        :keystoneType="keystone.keystoneType.value"
        :keystoneCbor="keystone.keystoneCbor.value"
        @scan="keystone.onKeystoneScan"
        @error="keystone.failKeystone"
        @close="keystone.cancelKeystone"
      />

      <!-- PRF/PassKey host prompt — bridges PassKeyAuthButton's @success (the same
           component + flow SwapSheet.vue uses at SwapSheet.vue:229-235) into the
           signer's getPrfBytes() promise. -->
      <BaseDialog
        v-if="prfPromptVisible"
        :isOpen="prfPromptVisible"
        :width="380"
        :min-height="0"
        persistent
        :title="$t('security.authenticateWithPassKey')"
        :subtitle="$t('miniGero.prfAuthPrompt')"
        @close="onPassKeyCancel"
      >
        <v-card-text class="pt-4">
          <PassKeyAuthButton @success="onPassKeySuccess" @error="onPassKeyErrorHandler" />
        </v-card-text>
      </BaseDialog>

      <!-- Ledger transport host prompt — `btSupported` means the device CAN use
           Bluetooth, not that it is connected that way, so a plugged-in Ledger must
           not be forced onto Bluetooth. Ask before signing, like the Send and
           governance dialogs' USB/Bluetooth toggle. Backs the signer's getIsBT(). -->
      <BaseDialog
        v-if="transportPromptVisible"
        :isOpen="transportPromptVisible"
        :width="380"
        :min-height="0"
        persistent
        :title="$t('wallet.ledgerTransport')"
        :subtitle="$t('miniGero.connectLedger')"
        @close="onTransportCancel"
      >
        <v-card-text class="pt-4">
          <div class="gero-swap-embed__actions">
            <GButton tier="secondary" @click="onTransportChosen(true)">
              {{ $t('governance.bluetooth') }}
            </GButton>
            <GButton tier="primary" @click="onTransportChosen(false)">
              {{ $t('governance.usb') }}
            </GButton>
          </div>
        </v-card-text>
      </BaseDialog>

      <!-- Spending-password host prompt — no reusable "enter spending password" dialog
           exists; SwapSheet.vue collects it inline via a v-text-field in its own review
           step (SwapSheet.vue:200-221). We recreate that same input inside BaseDialog
           (the shared modal shell every other host prompt here uses) rather than
           inventing new input/validation logic. Backs the signer's getPassword(). -->
      <BaseDialog
        v-if="pwPromptVisible"
        :isOpen="pwPromptVisible"
        :width="380"
        :min-height="0"
        persistent
        :title="$t('wallet.spendingPassword')"
        @close="onPasswordCancel"
      >
        <v-card-text class="pt-4">
          <v-text-field
            v-model="pwValue"
            type="password"
            variant="outlined"
            density="compact"
            hide-details
            autofocus
            :placeholder="$t('wallet.enterPassword')"
            @keydown.enter="onPasswordConfirm"
          />
          <div class="d-flex align-center mt-4" style="gap: 8px">
            <v-btn variant="text" @click="onPasswordCancel">{{ $t('common.cancel') }}</v-btn>
            <v-spacer />
            <v-btn color="primary" :disabled="!pwValue" @click="onPasswordConfirm">
              {{ $t('common.confirm') }}
            </v-btn>
          </div>
        </v-card-text>
      </BaseDialog>

      <SwapMergeDialog v-if="mergeOpen" :open="mergeOpen" :cache="mergeCache" @close="mergeOpen = false" @merged="onMerged" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import { useNativeSwapSigner } from '../composables/useNativeSwapSigner';
import { createLedgerSigningClick, startsWidgetSigning } from '../composables/ledgerSigningClick';
import { DeviceConnectError } from '@/shared/composables/useHardwareTxSigner';
import ledgerUtils from '@/shared/utils/ledger';
import { swapNeedsMerge } from '../composables/swapMergeNeed';
import { paymentUtxos } from '@/shared/utils/pendingSpends';
import SwapMergeDialog from './SwapMergeDialog.vue';
import { createSweepCache } from '@/api/sweepCache';
import DialogDrawer from '@/shared/dialogs/DialogDrawer.vue';
import {
  TOKEN_SALE_LIMIT_ADA, routeFromQuoteEvent, swapSpendBound, toBaseUnits, type QuotedRoute, type SwapIntent,
} from '../composables/orderSpendBound';
import { TxIntentMismatchError, type SpendBound } from '@/shared/utils/txIntentGuard';
import { confirmTokenDecimals, TokenDecimalsError } from '@/shared/utils/verifiedDecimals';
import { useSwapTokenResolver, buildHeldBalanceMap } from '../composables/useSwapTokenResolver';
import TokenMetadataStore from '@/stores/tokenMetadataStore';
import { refreshSwapTokensIfStale } from '../swapTokenRefresh';
import { swapWidgetLocale } from '../swapWidgetLocale';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { getTokenByUnit, marketTokensRef } from '@/modules/market/composables/useMarketData';
import { resolveAsset, resolvePaymentKeyHash } from '@/shared/utils/resolver';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import { toNexusNetwork } from '@/api/nexus-tx-api';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { WalletType } from '@/models/types';
import snackbar from '@/plugins/snackbar';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import i18n from '@/plugins/i18n';
import TokenSunsetTooltip from '@/shared/components/TokenSunsetTooltip.vue';
import { isWoundDown, TOKEN_WOUND_DOWN } from '@/shared/utils/tokenSunset';
import { trackUsage } from '@/services/usageCounters/trackUsage';

interface Props {
  tokenIn?: string;
  tokenOut?: string;
  context?: 'page' | 'dialog' | 'sidepanel';
  /** The host already shows the wind-down notice (issue 1780), so the widget leaves its own out. */
  hideSunsetNotice?: boolean;
}
const props = defineProps<Props>();

const emit = defineEmits<{
  (e: 'swap-submitted', detail: unknown): void;
  (e: 'swap-error', detail: unknown): void;
  (e: 'token-change', detail: unknown): void;
}>();

const geroSwapEl = ref<HTMLElement | null>(null);

const isSwapEnabled = computed(() => featureFlagsStore.isSwapEnabled());

// ── Default Buying token = GERO (only when the host didn't configure one) ──
// Resolved lazily from TokenMetadataStore once the swap-tradable registry has hydrated
// (it's `{}` right after login/reload — see useSwapTokenResolver.ts's hydration-race
// doc comment). Left unset (widget shows 'Select') until then.
const defaultGeroTokenOut = ref<string | undefined>(undefined);
// Set true the first time the user interacts with either token selector inside the
// widget (see onTokenChange below), so a later GERO resolution / catalog rebuild never
// stomps the user's own choice with the default.
const userPickedTokens = ref(false);
// The pair the widget reported in its last token-change, once the user picked. Bound again
// when the widget is re-created (the maintenance and network watches at the end): a new
// element defaults Selling to ADA, so after a flip (Buying = ADA) it would open on ADA→ADA.
const pickedTokenIn = ref<string | undefined>(undefined);
const pickedTokenOut = ref<string | undefined>(undefined);

/**
 * `source()`, except that once it gave a string it never gives undefined again: it repeats
 * the last string, which is what the widget shows. Vue sets a declared prop of a Vue custom
 * element as a property, and patchDOMProp turns undefined into '' when the property held a
 * string. The widget ignores undefined but takes '' as "no token", so moving a binding back
 * to undefined emptied that side (the Buying side after picking a token, 2026-11-29).
 */
function keepBoundToken(source: () => string | undefined) {
  let last: string | undefined;
  return computed(() => {
    const value = source();
    if (value !== undefined) last = value;
    return last;
  });
}

// Explicit host config (props.tokenIn / props.tokenOut) always wins; then the user's own
// pick; then, for Buying, the resolved GERO default (undefined until resolved).
//
// A pick equal to the OTHER side's host prop is not bound: a host that fixes only one side
// (TokenDetailPanel and the Portfolio swap dialog pass tokenOut) still binds that side after
// a flip, so binding the flipped pick too would open a re-created widget on T -> T. That
// side keeps what it bound before (keepBoundToken), or the widget's own default.
const pickFor = (picked: string | undefined, otherHostToken: string | undefined) =>
  picked !== undefined && picked === otherHostToken ? undefined : picked;
const resolvedTokenIn = keepBoundToken(() => {
  if (props.tokenIn !== undefined) return props.tokenIn;
  return userPickedTokens.value ? pickFor(pickedTokenIn.value, props.tokenOut) : undefined;
});
const resolvedTokenOut = keepBoundToken(() => {
  if (props.tokenOut !== undefined) return props.tokenOut;
  if (userPickedTokens.value) return pickFor(pickedTokenOut.value, props.tokenIn);
  return defaultGeroTokenOut.value;
});

// ── Tokens being wound down (issue 1780) ──
// The pair the widget shows: the user's pick once there is one, otherwise what is bound.
// Selling defaults to ADA in the widget.
const pairIn = computed(() => (userPickedTokens.value ? pickedTokenIn.value : resolvedTokenIn.value) || 'lovelace');
const pairOut = computed(() => (userPickedTokens.value ? pickedTokenOut.value : resolvedTokenOut.value));
const sunsetSides = computed(() => [...new Set([pairIn.value, pairOut.value])]
  .filter((unit): unit is string => !!unit)
  .map(unit => ({ unit, token: getTokenByUnit(unit) }))
  .filter(({ token }) => !!token?.sunset)
  .map(({ unit, token }) => ({ unit, ticker: token?.ticker || unit, sunset: token?.sunset ?? null })));
/** The token to receive, when buying it is over: the swap API refuses that swap. */
const buyingWoundDownUnit = computed(() => {
  const unit = pairOut.value;
  return unit && isWoundDown(getTokenByUnit(unit)?.sunset) ? unit : undefined;
});
/** A host that fixes the token to receive (a dialog opened to buy one token) keeps it. */
const canFlipToSell = computed(() => props.tokenOut === undefined);
/** Turn the pair around: sell the wound-down token for ADA, the way a holder exits. */
function sellWoundDownInstead(unit: string) {
  pickedTokenIn.value = unit;
  pickedTokenOut.value = 'lovelace';
  userPickedTokens.value = true;
  sellingUnit.value = unit;
}

// The tooltip hangs on the widget's own button for the token (`.gs-pill`, sell side first),
// found by its ticker and, failing that, by side. It opens by itself when the token comes into
// the pair and closes after SUNSET_TIP_MS; hovering the button shows it again.
const SUNSET_TIP_MS = 8000;
const sunsetAnchors = ref<Record<string, Element>>({});
const sunsetTipOpen = ref<Record<string, boolean>>({});
const sunsetTipTimers = new Map<string, ReturnType<typeof setTimeout>>();
function sunsetAnchorFor(unit: string, ticker: string): Element | undefined {
  const pills = Array.from(geroSwapEl.value?.querySelectorAll('.gs-pill') ?? []);
  const byTicker = pills.find(pill => pill.querySelector('.gs-pill-ticker')?.textContent?.trim() === ticker);
  if (byTicker) return byTicker;
  if (unit === pairIn.value) return pills[0];
  return unit === pairOut.value ? pills[1] : undefined;
}
async function showSunsetTips(units: string[]) {
  // The widget re-renders its buttons after its props change: wait for that frame.
  await nextTick();
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const anchors: Record<string, Element> = {};
  for (const side of sunsetSides.value) {
    const anchor = sunsetAnchorFor(side.unit, side.ticker);
    if (anchor) anchors[side.unit] = anchor;
  }
  sunsetAnchors.value = anchors;
  for (const unit of units) {
    if (!anchors[unit]) continue;
    sunsetTipOpen.value = { ...sunsetTipOpen.value, [unit]: true };
    clearTimeout(sunsetTipTimers.get(unit));
    sunsetTipTimers.set(unit, setTimeout(() => {
      sunsetTipOpen.value = { ...sunsetTipOpen.value, [unit]: false };
      sunsetTipTimers.delete(unit);
    }, SUNSET_TIP_MS));
  }
}
watch(() => sunsetSides.value.map(side => side.unit), (units, previous = []) => {
  const added = units.filter(unit => !previous.includes(unit));
  if (props.hideSunsetNotice || !units.length) {
    sunsetAnchors.value = {};
    return;
  }
  void showSunsetTips(added);
}, { immediate: true });
onBeforeUnmount(() => { for (const timer of sunsetTipTimers.values()) clearTimeout(timer); });

function resolveGeroUnit(): string | undefined {
  const stored = Object.values(TokenMetadataStore.state.tokens || {}) as StoredCatalogToken[];
  return stored.find(t => (t.ticker ?? '').toUpperCase() === 'GERO')?.unit;
}

function tryResolveDefaultGeroTokenOut() {
  if (props.tokenOut !== undefined || userPickedTokens.value || defaultGeroTokenOut.value) return;
  const unit = resolveGeroUnit();
  if (unit) defaultGeroTokenOut.value = unit;
}

// gero-backend's Nexus proxy — same base URL every other Nexus-facing client in this
// codebase uses (nexus-tx-api.ts, nexus-swap.api.ts).
const baseUrl = (import.meta.env['VITE_NEXUS_URL'] as string | undefined) || undefined;

// Nexus's aggregator endpoints expect the chain-prefixed slug ('cardano-mainnet' /
// 'cardano-preprod'), same as nexus-tx-api.ts's other endpoints — see toNexusNetwork's
// doc comment there. Reused (not duplicated) for consistency.
const network = computed(() => toNexusNetwork(walletStore.loggedWallet?.network));

// ── Spending-password host prompt (Normal wallet path) ──
const pwPromptVisible = ref(false);
const pwValue = ref('');
let pwResolve: ((v: string) => void) | null = null;
let pwReject: ((e: Error) => void) | null = null;

async function getPassword(): Promise<string> {
  pwValue.value = '';
  pwPromptVisible.value = true;
  return new Promise<string>((resolve, reject) => {
    pwResolve = resolve;
    pwReject = reject;
  });
}

function onPasswordConfirm() {
  if (!pwValue.value) return;
  const value = pwValue.value;
  pwPromptVisible.value = false;
  pwValue.value = '';
  pwResolve?.(value);
  pwResolve = null;
  pwReject = null;
}

function onPasswordCancel() {
  pwPromptVisible.value = false;
  pwValue.value = '';
  pwReject?.(new Error('Spending password entry cancelled'));
  pwResolve = null;
  pwReject = null;
}

// ── PRF/PassKey host prompt ──
// Backs getPrfBytes() with the SAME PassKeyAuthButton component + @success flow
// SwapSheet.vue uses for PRF wallets: the button drives its own WebAuthn/popup flow
// and emits the raw PRF-decrypted private key bytes on success.
const prfPromptVisible = ref(false);
let prfResolve: ((bytes: Uint8Array) => void) | null = null;
let prfReject: ((e: Error) => void) | null = null;

async function getPrfBytes(): Promise<Uint8Array> {
  prfPromptVisible.value = true;
  return new Promise<Uint8Array>((resolve, reject) => {
    prfResolve = resolve;
    prfReject = reject;
  });
}

function onPassKeySuccess(privateKeyBytes: Uint8Array) {
  prfPromptVisible.value = false;
  prfResolve?.(privateKeyBytes);
  prfResolve = null;
  prfReject = null;
}

function onPassKeyErrorHandler(error: Error) {
  prfPromptVisible.value = false;
  prfReject?.(error);
  prfResolve = null;
  prfReject = null;
}

function onPassKeyCancel() {
  prfPromptVisible.value = false;
  prfReject?.(new Error('PassKey authentication cancelled'));
  prfResolve = null;
  prfReject = null;
}

// ── Ledger transport host prompt ──
// USB unless the user picks Bluetooth for this signature. `btSupported` says the device
// CAN do Bluetooth, not that it is connected that way, so it only decides whether to
// ask — the same choice the Send and governance dialogs offer (`isBT`, default false).
const isBT = ref(false);
const transportPromptVisible = ref(false);
let transportResolve: (() => void) | null = null;
let transportReject: ((e: Error) => void) | null = null;

function chooseTransport(): Promise<void> {
  transportPromptVisible.value = true;
  return new Promise<void>((resolve, reject) => {
    transportResolve = resolve;
    transportReject = reject;
  });
}

function onTransportChosen(bluetooth: boolean) {
  isBT.value = bluetooth;
  transportPromptVisible.value = false;
  transportResolve?.();
  transportResolve = null;
  transportReject = null;
}

function onTransportCancel() {
  transportPromptVisible.value = false;
  transportReject?.(new Error('Ledger transport selection cancelled'));
  transportResolve = null;
  transportReject = null;
}

// A quote only tells us an order is being placed. What the signer lets the order take
// comes from what the user asked for: the token they are selling (our prop and the
// widget's own token-change events) and the amount they typed (the widget exposes its
// input as `amountIn`). Never from the quote: the server that quotes builds the order.
let quotedRoute: QuotedRoute | null = null;
const sellingUnit = ref<string>(props.tokenIn ?? 'lovelace');
watch(() => props.tokenIn, (unit) => {
  if (unit !== undefined) sellingUnit.value = unit;
});

async function currentSwapIntent(): Promise<SwapIntent | null> {
  if (!quotedRoute) return null;
  const tokenIn = sellingUnit.value;
  const typed = (geroSwapEl.value as unknown as { amountIn?: unknown } | null)?.amountIn;
  // The decimals the widget converted the typed amount with: ours, through resolveToken.
  const decimals = tokenIn === 'lovelace' ? 6 : (await resolveToken(tokenIn))?.decimals;
  if (typeof decimals !== 'number') return null;
  // They come from the catalogue and gero-sync: the budget is sized with the ones gero-backend
  // confirms, and a token whose decimals it does not confirm gets none (verifiedDecimals.ts).
  const confirmed = tokenIn === 'lovelace'
    ? decimals
    : (await confirmTokenDecimals([{ unit: tokenIn, decimals }], walletStore.loggedWallet)).get(tokenIn);
  if (typeof confirmed !== 'number') return null;
  const amountIn = toBaseUnits(typed, confirmed);
  return amountIn ? { tokenIn, amountIn } : null;
}

// ── Merge first: a sale the largest UTxOs one transaction holds cannot cover ──
// The aggregator selects inputs largest first with no cap, so such a swap comes back too
// large for any node (the signer refuses it). The wallet offers to merge itself first; the
// swap goes once that merge is in a block. Only a password, PassKey or Google wallet signs
// a merge under one approval, so only those are offered one.
const mergeNeeded = ref(false);
const mergeOpen = ref(false);
/** Merges the dialog built, kept here so opening it again does not rebuild them (see createSweepCache). */
const mergeCache = createSweepCache();
/** The merge sent from here, by its last transaction, until the wallet holds its output. */
const mergeLanding = ref<string | null>(null);
const canMerge = computed(() =>
  walletStore.loggedWallet?.type === WalletType.Normal || walletStore.loggedWallet?.type === WalletType.Google);
const mergeOffered = computed(() => mergeNeeded.value && canMerge.value);
// The drawer holds the offer and then the merge landing: named for the merge, it fits both.
const mergeDrawerLabel = computed(() => String(i18n.t('swap.mergeTitle')));
// The widget renders its own copy (issue 1591): hand it the wallet's language where it
// ships one, else English (swapWidgetLocale.ts), and follow a change.
const widgetLocale = computed(() => swapWidgetLocale(i18n.locale));
// Change the custom element's palette in place, preserving the pair, amount and open sheet.
const widgetTheme = computed(() => JSON.stringify({ mode: resolvedTheme.value }));

function swapUtxos(): Cardano.Utxo[] {
  return paymentUtxos((walletStore.utxos ?? []) as Cardano.Utxo[], walletStore.collateral as Cardano.Utxo | null | undefined, walletStore.transactions);
}
const mergeUtxoCount = computed(() => swapUtxos().length);

async function checkMergeNeed(): Promise<void> {
  try {
    const intent = await currentSwapIntent();
    mergeNeeded.value = !!intent && !mergeLanding.value && swapNeedsMerge(swapUtxos(), intent.tokenIn, intent.amountIn);
  } catch {
    mergeNeeded.value = false;
  }
}

function onMerged(txId: string): void {
  mergeLanding.value = txId;
  mergeNeeded.value = false;
}

// The merge has landed once the wallet holds an output of its last transaction.
watch(() => walletStore.utxos, (utxos) => {
  const landing = mergeLanding.value;
  if (!landing || !((utxos ?? []) as Cardano.Utxo[]).some(([txIn]) => txIn.txId === landing)) return;
  mergeLanding.value = null;
  void checkMergeNeed();
});

/** The budget for the order being signed, or null (only a signature taking almost nothing passes). */
async function spendBoundForSignature(): Promise<SpendBound | null> {
  try {
    const intent = await currentSwapIntent();
    return intent ? swapSpendBound(intent) : null;
  } catch (e) {
    // Said as itself, not as the order exceeding a near-zero budget.
    if (e instanceof TokenDecimalsError) throw e;
    return null;
  }
}

// A USB-only Ledger is opened on the widget's Swap and Cancel order clicks, while Chrome may
// still show its device picker; the signature takes that click's outcome (ledgerSigningClick.ts).
const ledgerClick = createLedgerSigningClick();

const { signer: sharedSigner, keystone } = useNativeSwapSigner({
  getPassword,
  getPrfBytes,
  getIsBT: () => isBT.value,
  getSpendBound: spendBoundForSignature,
  orderBuilder: 'swapAggregator',
  takeDeviceConnect: ledgerClick.take,
});

// Why the wallet last refused to sign, for onSwapError: the widget reports a signer
// error with code UNKNOWN, which would otherwise show a generic message.
let signRefusal: string | null = null;

/** A refused order, reworded when it is a token sale over the size the budget allows. */
function refusalFor(error: TxIntentMismatchError): TxIntentMismatchError {
  const tokenSale = quotedRoute !== null && sellingUnit.value !== 'lovelace';
  if (!tokenSale || !error.violations.includes('spendExceeded')) return error;
  const message = String(i18n.t('swap.tokenSaleTooLarge', { limit: String(TOKEN_SALE_LIMIT_ADA) }));
  return new TxIntentMismatchError(message, error.violations);
}

// The widget signs both swaps and order cancels through signTx, so the question sits
// in front of every Ledger signature. Everything else passes through unchanged.
const signer = {
  ...sharedSigner,
  async signTx(unsignedTxCbor: string): Promise<string> {
    const w = walletStore.loggedWallet;
    isBT.value = false;
    if (w?.type === WalletType.Ledger && w.btSupported) await chooseTransport();
    try {
      return await sharedSigner.signTx(unsignedTxCbor);
    } catch (e) {
      // The Ledger could not be reached: show why, as a refusal is shown.
      if (e instanceof DeviceConnectError) {
        signRefusal = e.message;
        throw e;
      }
      if (!(e instanceof TokenDecimalsError) && !(e instanceof TxIntentMismatchError)) throw e;
      // Refused before the device was asked to sign: free the Ledger the signature opened.
      if (w?.type === WalletType.Ledger) void ledgerUtils.releaseTransport();
      if (e instanceof TokenDecimalsError) {
        signRefusal = e.message;
        throw e;
      }
      const refused = refusalFor(e);
      signRefusal = refused.message;
      throw refused;
    }
  },
};
const { resolveToken } = useSwapTokenResolver();

// PASSIVE market-cache access: `getTokenByUnit` (token logos) and `marketTokensRef`
// (the reactive cache, to re-run buildTokenCatalog() once data arrives) are imported
// as module-level readers — we deliberately do NOT call useMarketData() here, so the
// swap never registers a poll consumer or starts the 15s price interval. It reads
// whatever the shared cache already holds (populated by the dashboard/market page)
// and reacts when that updates. Icons stay empty only if nothing else ever polled.
const allTokens = marketTokensRef;

// ── Balance line + MAX button: no host wiring needed ──
// The widget handles MAX internally (no CustomEvent reaches the <gero-swap> host).
// It reads the balance from signer.getUtxos(), the same set the aggregator
// coin-selects from, and falls back to the `balance` we supply via
// resolveToken()/buildTokenCatalog() when the signer can't be read. MAX on ADA
// subtracts the quoted route's fee leg (12 ADA before a quote exists), so the
// filled amount can always be built.

/**
 * Shape of an entry in `tokenMetadataStore.state.tokens` (see
 * `useSwapTokenResolver.ts`'s `StoredTokenMeta` for the source-of-truth
 * definition — duplicated minimally here since that type isn't exported).
 */
interface StoredCatalogToken {
  unit: string;
  name?: string;
  ticker?: string;
  decimals?: number | string;
  verified?: boolean;
  price?: number;
}

/**
 * Shape of a `node.tokens` catalog entry. `img` is deliberately optional/nullable
 * (not a required `string`): the lovelace/ADA entry omits it on purpose (see
 * `buildTokenCatalog()` below) so the widget falls back to its own bundled ADA
 * icon instead of a transiently-empty host-supplied chain logo.
 */
interface CatalogToken extends StoredCatalogToken {
  img?: string | null;
  balance?: string;
  /** ADA-denominated price (market-data), for the dialog's ADA price sub-line. */
  priceAda?: number;
  /** 24h price change %, drives the dialog's coloured ChangeBadge. */
  change24h?: number;
  /** Market cap (market-data), used to rank the picker's non-ADA/non-held tokens. */
  mcap?: number | null;
}

/**
 * Builds the widget's optional token-search catalog (`node.tokens`), enriching
 * each swap-tradable entry with `img` (from `resolveAsset`'s local-cache
 * lookup — same sourcing as `useSwapTokenResolver.ts`'s `resolveToken`) and
 * `balance` (base-units string, from a single held-balance lookup built once
 * via `buildHeldBalanceMap()` rather than re-derived per token). Also ensures
 * ADA/lovelace appears as a catalog entry — it's swap's native currency but
 * isn't part of the tradable-token registry.
 */
// The swap-tradable registry (TokenMetadataStore) represents native ADA with
// its own entry — seen with an empty/`'ada'` unit and/or ticker 'ADA' — distinct from
// the `'lovelace'` unit this app uses everywhere else. Every such entry must be
// filtered out before the catalog is built so exactly ONE ADA/lovelace row survives
// (see buildTokenCatalog() below); otherwise the token list shows two ADA rows: the
// registry's own (no wallet balance attached) and the one this code adds (which does
// carry the real held balance).
function isAdaLike(token: { unit: string; ticker?: string }): boolean {
  return token.unit === 'lovelace' || token.unit === '' || token.unit === 'ada' ||
    (token.ticker ?? '').toUpperCase() === 'ADA';
}

function buildTokenCatalog(): CatalogToken[] {
  const heldBalances = buildHeldBalanceMap();
  const stored = Object.values(TokenMetadataStore.state.tokens || {}) as StoredCatalogToken[];

  // Token logos come from market-data (market.gerowallet.io via Nexus) — the
  // app's single source of truth. Use getTokenByUnit(unit)?.img (market logo
  // only, no chainLogo fallback) so an unlisted token shows a letter avatar
  // rather than the ADA logo. `unit` here is the same key `TokenMetadataStore`
  // is keyed by (the registry's token_id) and the same string useSwapTokenResolver.ts's
  // resolveToken() already passes to this same getTokenByUnit() — i.e. the plain
  // Cardano "unit" (policyId + assetNameHex, no separator) used consistently
  // everywhere in this codebase, so no key-format normalization is needed here.
  const catalog: CatalogToken[] = stored
    .filter(token => !isAdaLike(token))
    .map(token => {
      // Enrich each entry from market-data (single lookup). Price/priceAda/change
      // drive the dialog's price + 24h-change columns (the token store's own
      // `price` is often 0/stale, so prefer the market value). Logo falls back to
      // the on-chain asset cache (resolveAsset — a synchronous local lookup) when
      // market-data has no image, so more tokens show a real icon.
      const mkt = getTokenByUnit(token.unit);
      return {
        ...token,
        img: mkt?.img || resolveAsset({ unit: token.unit } as never)?.img || null,
        price: mkt?.price ?? token.price,
        priceAda: mkt?.priceAda,
        change24h: mkt?.change24h,
        mcap: mkt?.mcap ?? null,
        balance: heldBalances.get(token.unit),
      };
    });

  // Single canonical ADA/lovelace entry, always added (any registry duplicate was
  // already filtered out above), carrying the actual held balance + market price/change.
  // market-data keys the native token by 'lovelace' (see useMarketData nativeToken),
  // so getTokenByUnit('lovelace') gives ADA's USD price + 24h change for the dialog.
  const adaMkt = getTokenByUnit('lovelace');
  catalog.push({
    unit: 'lovelace',
    decimals: 6,
    ticker: 'ADA',
    name: 'Cardano', // dialog name line — show "Cardano", not the raw "lovelace" unit
    verified: true,
    price: adaMkt?.price,
    priceAda: 1,
    change24h: adaMkt?.change24h,
    // Deliberately NO `img` here — the widget seeds ADA's own bundled data-URI icon
    // (self-contained, no flicker), used in both the token trigger and the dialog.
    balance: heldBalances.get('lovelace'),
  });

  return catalog;
}

// The widget's Swap History needs the owner payment-key-hash to fetch indexed DEX orders.
// We already hold the wallet's bech32 base address; derive the pkh from it (handles base +
// enterprise addresses). Returns undefined when no wallet/address (widget then shows local
// pending swaps only). resolvePaymentKeyHash throws on an unresolvable address — never let
// that break wiring.
function resolveOwnerPkh(): string | undefined {
  const addr = walletStore.loggedWallet?.baseAddress;
  if (!addr) return undefined;
  try {
    return resolvePaymentKeyHash(addr).toString();
  } catch {
    return undefined;
  }
}

function wireProps() {
  const node = geroSwapEl.value as (HTMLElement & Record<string, unknown>) | null;
  if (!node) return;
  node['signer'] = signer;
  node['resolveToken'] = resolveToken;
  node['tokens'] = buildTokenCatalog(); // optional catalog
  node['ownerPkh'] = resolveOwnerPkh(); // for in-widget swap history (indexed orders lookup)
}

// The widget is a Vue custom element: it dispatches every emit as a CustomEvent whose
// `detail` is the emit's argument ARRAY (`[payload]`), not the payload. Reading
// `detail.txHash` off that array silently found nothing, so swaps were never
// registered for fill/cancel alerts and error codes never mapped to a message.
// A plain payload (older builds, tests) is accepted as well.
function widgetPayload(e: Event): unknown {
  const detail = (e as CustomEvent).detail;
  return Array.isArray(detail) ? detail[0] : detail;
}

// Ask the worker to watch this swap for a fill or cancel push. Fire-and-forget: a wallet that has not
// opted in to notifications answers not_registered, and nothing here may block or break the emit.
function registerSwapForAlerts(detail: unknown) {
  const txHash = (detail as { txHash?: unknown } | undefined)?.txHash;
  if (typeof txHash !== 'string' || !/^[0-9a-f]{64}$/.test(txHash)) return;
  const ownerPkh = resolveOwnerPkh();
  const walletId = walletStore.loggedWallet?.id;
  if (!ownerPkh || walletId === undefined) return;
  try {
    Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.NOTIFY_WATCH_ORDERS,
      data: { walletId, ownerPkh, txHashes: [txHash] },
    }).catch(() => undefined);
  } catch {
    // alerts are best-effort
  }
}

// Whether the user pressed the widget's Swap button and that swap has not ended yet. The
// widget asks for a new quote every 10 seconds and reports each one that fails as a
// swap-error, already shown under its amounts, so only a failure of the user's own swap
// is worth an alert.
let swapStarted = false;
function onWidgetClick(e: Event) {
  if (startsWidgetSigning(e)) swapStarted = true;
  ledgerClick.onClick(e);
}

function onQuote(e: Event) {
  swapStarted = false;
  quotedRoute = routeFromQuoteEvent(widgetPayload(e));
  void checkMergeNeed();
}

function onSwapSubmitted(e: Event) {
  // The quote is spent: a later signature (e.g. an order cancel) gets no budget from it.
  quotedRoute = null;
  swapStarted = false;
  const detail = widgetPayload(e);
  trackUsage({ type: 'feature_done', subject: 'swap' });
  emit('swap-submitted', detail);
  registerSwapForAlerts(detail);
}

// Widget error codes observed in src/vendor/gero-swap/gero-swap.js — mapped to existing
// i18n keys where one already fits, so all 5 mount sites get a friendly, translated
// message even though only SwapDialog.vue listens for @swap-error itself.
const SWAP_ERROR_CODE_TO_I18N_KEY: Record<string, string> = {
  NO_ROUTE: 'swap.poolNotFound',
  UNKNOWN_TOKEN_DECIMALS: 'swap.unknownTokenDecimals',
  UNKNOWN: 'errors.unknownError',
};

function onSwapError(e: Event) {
  // The swap ended: a Ledger its click opened and no signature took (a failed build) is freed.
  ledgerClick.release();
  const detail = widgetPayload(e) as { code?: string; message?: string } | undefined;
  emit('swap-error', detail);

  const refusal = signRefusal;
  signRefusal = null;
  const failedSwap = swapStarted || refusal !== null;
  swapStarted = false;
  // Unknown decimals stop the quote before it is asked for, and the widget says nothing itself.
  if (!failedSwap && detail?.code !== 'UNKNOWN_TOKEN_DECIMALS') return;
  // A wound-down token (issue 1780): the server decides and says why, so its message is shown
  // as it is (never mapped to a key here), which also covers a clock or cached price row behind.
  const key = detail?.code && detail.code !== TOKEN_WOUND_DOWN ? SWAP_ERROR_CODE_TO_I18N_KEY[detail.code] : undefined;
  const text = refusal && detail?.message === refusal
    ? refusal
    : key ? (i18n.t(key) as string) : detail?.message || (i18n.t('errors.unknownError') as string);
  snackbar.setError(text);
}
function onTokenChange(e: Event) {
  // Any token-change event only ever originates from a genuine user interaction inside
  // the widget (inbound host->prop syncing is silent — see GeroSwap.ce.vue's "no echo
  // emit" comment), so from here on the default-GERO logic above must never override
  // whatever the user has chosen.
  const detail = widgetPayload(e) as { tokenIn?: unknown; tokenOut?: unknown } | undefined;
  const { tokenIn, tokenOut } = detail ?? {};
  // Read before the flag flips: a side the event does not name keeps what is bound now.
  pickedTokenIn.value = typeof tokenIn === 'string' ? tokenIn : resolvedTokenIn.value;
  pickedTokenOut.value = typeof tokenOut === 'string' ? tokenOut : resolvedTokenOut.value;
  userPickedTokens.value = true;
  if (typeof tokenIn === 'string' && tokenIn) sellingUnit.value = tokenIn;
  emit('token-change', detail);
}

function attach() {
  const node = geroSwapEl.value;
  if (!node) return;
  wireProps();
  tryResolveDefaultGeroTokenOut();
  node.addEventListener('quote', onQuote);
  node.addEventListener('swap-submitted', onSwapSubmitted);
  node.addEventListener('swap-error', onSwapError);
  node.addEventListener('token-change', onTokenChange);
  // Capture: the click reaches the host before the widget's own handler starts the build.
  node.addEventListener('click', onWidgetClick, true);
}

function detach() {
  if (catalogRebuildTimer) {
    clearTimeout(catalogRebuildTimer);
    catalogRebuildTimer = null;
  }
  // A Ledger a click opened and no signature took is closed with the widget.
  ledgerClick.release();
  const node = geroSwapEl.value;
  if (!node) return;
  node.removeEventListener('quote', onQuote);
  node.removeEventListener('swap-submitted', onSwapSubmitted);
  node.removeEventListener('swap-error', onSwapError);
  node.removeEventListener('token-change', onTokenChange);
  node.removeEventListener('click', onWidgetClick, true);
}

onMounted(attach);
// The token list is loaded at login and kept; refresh it if this page's copy is old, so a
// newly listed token appears in the picker without a lock/unlock. The catalog watch below
// rebuilds the picker when it lands.
onMounted(() => { void refreshSwapTokensIfStale(); });
onBeforeUnmount(detach);

// Re-seed the pair when the host changes tokenIn/tokenOut props (attributes update
// automatically via the template binding; properties need an explicit re-wire).
watch(() => [props.tokenIn, props.tokenOut], wireProps);

// ── Reactive catalog rebuild ──
// buildTokenCatalog() reads both TokenMetadataStore.state.tokens (the swap-tradable
// registry) and useMarketData()'s allTokens (icons/prices) — both hydrate
// asynchronously AFTER this component's initial mount/wireProps() call. Without this,
// node.tokens is assigned once, before either source has data, and icons stay
// permanently undefined even after the data arrives. Re-run wireProps() (which
// rebuilds the whole catalog and reassigns node.tokens, reusing the same geroSwapEl
// ref) whenever either source changes.
//
// Debounced (not immediate) because allTokens is replaced wholesale on every 15s
// price-poll tick (see useMarketData.ts's pollPrices) — coalesce those plus any
// near-simultaneous TokenMetadataStore update into a single rebuild rather than
// rebuilding the full catalog twice in the same tick.
let catalogRebuildTimer: ReturnType<typeof setTimeout> | null = null;
const CATALOG_REBUILD_DEBOUNCE_MS = 200;

// Only the TOKEN SET (which units exist) needs a full node.tokens rebuild — a price
// tick on allTokens replaces the whole array wholesale but essentially never changes
// which units exist, so without this guard every 15s poll would still rebuild+reassign
// the entire catalog (churning every TokenSelector/SelectTokenDialog row) for nothing.
// Sorted-units string is cheap to compute and cheap to compare.
let lastCatalogUnitsKey = '';
// Set when the wallet's UTxO set changes; forces the next rebuild even if the token set
// did not change (see the walletStore.utxos watch below).
let holdingsChanged = false;
function computeCatalogUnitsKey(): string {
  const stored = Object.values(TokenMetadataStore.state.tokens || {}) as StoredCatalogToken[];
  const units = stored.filter(token => !isAdaLike(token)).map(token => token.unit);
  units.push('lovelace');
  return units.sort().join(',');
}

function scheduleCatalogRebuild() {
  if (catalogRebuildTimer) clearTimeout(catalogRebuildTimer);
  catalogRebuildTimer = setTimeout(() => {
    catalogRebuildTimer = null;

    // Independent of whether the token SET changed below: pick up GERO as soon as
    // the registry has it (see the default-GERO block near the top of this file).
    tryResolveDefaultGeroTokenOut();

    const key = computeCatalogUnitsKey();
    // Token SET unchanged and holdings unchanged: skip the rebuild.
    if (key === lastCatalogUnitsKey && !holdingsChanged) return;
    lastCatalogUnitsKey = key;
    holdingsChanged = false;
    wireProps();
  }, CATALOG_REBUILD_DEBOUNCE_MS);
}

// Token catalog hydrates asynchronously post-login (see useSwapTokenResolver.ts) —
// rebuild once it lands. `state.tokens` is always reassigned wholesale (never
// mutated in place — see tokenMetadataStore.ts's setTokens()/broadcastTokenPatch()),
// so a shallow (non-deep) watch already fires correctly on every real update.
watch(() => TokenMetadataStore.state.tokens, scheduleCatalogRebuild);

// Market-data (icons/prices) also hydrates asynchronously — same reasoning as above.
// `allTokens.value` is always reassigned wholesale in fetchAllTokens() (never mutated
// in place), so a shallow watch is sufficient and far cheaper than a deep watch over
// what can be a large array of MarketToken objects (each carrying a sparkline array).
watch(allTokens, scheduleCatalogRebuild);

// Holdings changed: sync hydrated after login, funds arrived, a swap settled. The signer
// keeps its identity, so the widget only re-reads the wallet's UTxOs when `tokens` is
// reassigned (or the pair changes). Re-send the catalog, which also refreshes its balances,
// or a balance read before the change stays on screen and can block Swap.
// `setUtxos()` and the browser-context broadcast both reassign the array, so a shallow
// watch fires on every real change.
watch(() => walletStore.utxos, () => {
  holdingsChanged = true;
  scheduleCatalogRebuild();
});

// isSwapEnabled can flip the maintenance overlay in/out while mounted, which
// destroys/recreates the <gero-swap> element (v-if/v-else) — re-attach on re-entry.
watch(isSwapEnabled, async (enabled) => {
  if (!enabled) return;
  await nextTick();
  attach();
});

// network can flip from unsupported (undefined) to supported while mounted (e.g. the
// user switches wallets) — the network-guard branch also destroys/recreates
// <gero-swap>, so re-attach the same way.
watch(network, async (value) => {
  if (!value) return;
  await nextTick();
  attach();
});
</script>

<style scoped>
.gero-swap-embed {
  width: 100%;
  height: 100%;
}

/* Let the widget fill (and be bounded by) our height in the height-constrained
   contexts so its internal body scrolls and the swap CTA stays pinned. In 'page'
   context we leave the element at natural height (the page itself scrolls). */
.gero-swap-embed > gero-swap {
  display: block;
  --gero-font-family: var(--g-font-ui);
  --gero-accent: var(--g-accent);
  --gero-on-accent: var(--g-on-accent);
  --gero-text: var(--g-text-1);
  --gero-secondary: var(--g-text-2);
  --gero-muted: var(--g-text-3);
  --gero-bg: var(--g-surface);
  --gero-surface: var(--g-raised);
  --gero-panel: var(--g-glass-popover-fill);
  --gero-logo-plate: var(--g-logo-plate);
  --gero-line: var(--g-hairline-2);
  --gero-sheen: none;
  --gero-shadow: none;
  --gero-warning: var(--g-warning);
  --gero-error: var(--g-error);
  --gero-success: var(--g-success);
}
/* The widget supplies its own card gradient in both themes. Keep the
   page card and its nested surfaces consistent with wallet tables. */
.gero-swap-embed > gero-swap :deep(.gero-swap-root) {
  --gs-card: var(--g-surface);
  --gs-surface: var(--g-raised);
  --gs-shadow: none;
}
.gero-swap-embed--dialog > gero-swap,
.gero-swap-embed--sidepanel > gero-swap { height: 100%; min-height: 0; }

.gero-swap-embed__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--g-s-2);
}

/* A column, so it reads the same in the drawer, the side panel and the page. */
.gero-swap-embed__merge {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-4);
  margin-bottom: var(--g-s-3);
  text-align: left;
}

/* In the drawer it is the drawer's only card: no space to keep from the widget below. */
.dialog-drawer--side .gero-swap-embed__merge {
  margin-bottom: 0;
}

.gero-swap-embed__merge-action {
  margin-top: var(--g-s-2);
  align-self: stretch;
}

.gero-swap-embed__merge-title {
  margin: 0;
  color: var(--g-text-1);
  font-weight: 550;
}

.gero-swap-embed__merge-text {
  margin: 0;
  line-height: 1.5;
  color: var(--g-text-2);
}

.gero-swap-embed__maintenance {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 16px;
  text-align: center;
}
</style>
