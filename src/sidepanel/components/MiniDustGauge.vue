<template>
  <!-- Compact DUST battery for mini-Gero — same data + visual language as the
       dashboard's MidnightDustGauge (gradient fill, sand dividers, living
       dust), shrunk to a single row + slim bar. -->
  <v-card flat class="glass-liquid mini-dust" :class="{ 'is-charging': isCharging, 'is-full': isFull }">
    <div class="mini-dust__row">
      <span class="mini-dust__label">
        <v-icon size="x-small" class="mr-1" :color="isCharging || isFull ? 'var(--g-dust-gold)' : 'var(--g-icon-dim)'">
          {{ isCharging ? 'mdi-battery-charging-medium' : 'mdi-battery-50' }}
        </v-icon>
        {{ $t('midnight.dustBattery') }}
      </span>
      <span class="mini-dust__value">
        <template v-if="!hideBalances">{{ dustFmt }} {{ dustTicker }}</template>
        <template v-else>••••</template>
        <span class="mini-dust__pct"> · {{ pct.toFixed(1) }}%</span>
        <!-- Midnight data is paused: the last reading, not ticking. -->
      </span>
    </div>
    <div class="mini-dust__bar" role="progressbar" :aria-valuenow="pct" aria-valuemin="0" aria-valuemax="100">
      <div class="mini-dust__fill" :style="{ width: pct + '%' }" />
      <div
        v-for="n in 7"
        :key="n"
        class="mini-dust__divider"
        :class="{ 'mini-dust__divider--covered': (n * 100 / 8) <= pct }"
        :style="{ left: (n * 100 / 8) + '%' }"
      />
      <DustParticleCanvas :active="isCharging" :fill-pct="pct" />
    </div>
    <div class="mini-dust__sub">
      <!-- Midnight data is paused: the last reading, and the block it is based on, in place of the rate.
           Only for a registered wallet; "Not registered" and "pending" say more and stay. -->
      <span v-if="showEstimate" class="mini-dust__estimate g-num" data-test="dust-estimate">
        <v-icon size="12" color="warning" class="mr-1">mdi-pause-circle-outline</v-icon>{{ $t('midnight.dataPaused.estimateCaption', { block: tipHeightLabel, age: tipAge }) }}
      </span>
      <span v-else-if="isRegistered">+{{ rateFmt }} {{ dustTicker }}/s</span>
      <span v-else-if="isPending" class="mini-dust__pending">{{ $t('midnight.dustBatteryPending') }}</span>
      <span v-else>{{ $t('midnight.statusUnregistered') }}</span>
      <span v-if="isCharging"> · {{ timeToFullLabel }}</span>
    </div>

    <!-- Same sponsorship indication as the options-page battery: the side
         panel is where most sends start, so the state has to be visible here
         too. -->
    <MidnightSponsorStatus compact :revision="sponsorRevision" @choose="feeWalletOpen = true" />
    <MidnightFeeWalletDialog
      v-if="loggedWallet"
      :is-open="feeWalletOpen"
      :wallet-id="loggedWallet.id"
      :wallet-name="loggedWallet.name"
      :network="loggedWallet.network"
      @close="feeWalletOpen = false"
      @saved="onSponsorSaved"
    />
  </v-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, toRefs, watch } from 'vue';
import MidnightFeeWalletDialog from '@/modules/dashboard/dialogs/MidnightFeeWalletDialog.vue';
import MidnightSponsorStatus from '@/modules/dashboard/components/MidnightSponsorStatus.vue';
import { walletStore } from '@/stores/walletStore';
import { midnightStore } from '@/stores/midnightStore';
import { Network } from '@/models/types';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { getMidnightApi } from '@/api/midnight-api';
import { useMidnightDustLive } from '@/shared/composables/useMidnightDustLive';
import { useMidnightDataFreshness } from '@/shared/composables/useMidnightDataFreshness';
import { useDustPathB } from '@/shared/composables/useDustPathB';
import { getDustPendingForDestination, reconcileDustPendingForDestination } from '@/shared/composables/useDustPending';
import { useTranslation } from '@/shared/composables/useTranslation';
import DustParticleCanvas from '@/shared/components/DustParticleCanvas.vue';
import { debugLog } from '@/utils/debug';

const { t } = useTranslation();
const { loggedWallet } = toRefs(walletStore);
const hideBalances = computed(() => walletStore.config?.hideBalances || false);

const isMainnet = computed(() => loggedWallet.value?.network === Network.MAINNET);
const dustTicker = computed(() => (isMainnet.value ? 'DUST' : 'tDUST'));

const DUST_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.DUST);

const { dustBalance, dustGenerating, dustCap, registrationStatus, estimate: dustEstimate } = useMidnightDustLive();
const { heightLabel: tipHeightLabel, ageLabel: tipAge } = useMidnightDataFreshness();
const { pathBRegistered, pathBStakes, pathBIncomingStakes } = useDustPathB();

const isRegistered = computed(() => registrationStatus.value === 'Registered');

// Incoming cNIGHT registration pending (~2.5h relay, not yet in dustState).
// Reconcile against chain truth before recounting so a stale/failed
// submission can't sit as "pending" for the full TTL — same logic as the
// dashboard's MidnightDustGauge (this component is its sidepanel clone).
const incomingPending = ref(0);
// Same overlap guard as the dashboard's MidnightDustGauge (this component is
// its sidepanel clone) — onMounted + watch(registrationStatus) can fire
// close together on a Path-B wallet, and the two overlapping async calls
// would otherwise read-map/await/write-map out of order and flicker the pill.
//
// A busy call used to just DROP the overlapping one — but the dropped call
// is precisely the one carrying fresh `pathBStakes` for the `isResolved`
// clear, and once `registrationStatus` settles there's no guarantee of a
// later fire to pick it back up, so a real pending record could survive to
// TTL. Trailing-edge re-run instead: if a call comes in while busy, queue
// exactly one follow-up re-run from the `finally` (same fix as the dashboard
// gauge — keep both in sync).
let refreshPendingBusy = false;
let refreshPendingQueued = false;
async function refreshPending() {
  if (refreshPendingBusy) { refreshPendingQueued = true; return; }
  refreshPendingBusy = true;
  try {
    const dust = midnightStore.addresses?.dust ?? '';
    if (!dust) { incomingPending.value = 0; return; }
    const network = loggedWallet.value?.network;
    if (network) {
      await reconcileDustPendingForDestination(
        dust,
        (txHash) => getMidnightApi(network).cardanoTxExists(txHash),
        (stakeAddress) => pathBStakes.value.includes(stakeAddress),
      );
    }
    // The wallet may have switched while the reconcile above was in flight —
    // re-read rather than trust the `dust` captured at entry, so a stale
    // response can never overwrite the count for a DIFFERENT wallet.
    if ((midnightStore.addresses?.dust ?? '') !== dust) return;
    incomingPending.value = getDustPendingForDestination(dust).length;
  } finally {
    refreshPendingBusy = false;
    if (refreshPendingQueued) {
      refreshPendingQueued = false;
      safeRefreshPending();
    }
  }
}
function safeRefreshPending() {
  // Neither onMounted nor watch() awaits or catches its callback's promise,
  // so an uncaught rejection here (e.g. a localStorage quota error) would
  // become an unhandled rejection.
  refreshPending().catch((e) => debugLog('[MiniDustGauge] refreshPending failed', e));
}
onMounted(safeRefreshPending);
watch(registrationStatus, safeRefreshPending);
// Path B already reporting a live registration to this dust address is
// Registered, not pending. `pathBIncomingStakes` covers a registration
// confirmed on Cardano but not yet relayed — see MidnightDustGauge for why
// the localStorage marker alone wasn't enough.
const isPending = computed(() => !isRegistered.value
  && !pathBRegistered.value
  && (incomingPending.value > 0
    || pathBIncomingStakes.value.length > 0
    || registrationStatus.value === 'Pending'));
const pct = computed(() => {
  if (dustCap.value <= 0n) return 0;
  const p = Number((dustBalance.value * 10000n) / dustCap.value) / 100;
  return Math.max(0, Math.min(100, p));
});
const isFull = computed(() => isRegistered.value && dustCap.value > 0n && pct.value >= 99.95);
// No charging animation while Midnight data is paused: the value is not moving.
const isCharging = computed(() => isRegistered.value && dustGenerating.value > 0n && !isFull.value && !dustEstimate.value);
// The paused caption replaces the rate only: the registration state outranks it.
const showEstimate = computed(() => isRegistered.value && dustEstimate.value);

function fmt(value: bigint, digits: number): string {
  const whole = value / DUST_DIVISOR;
  const frac = (value % DUST_DIVISOR).toString().padStart(MIDNIGHT_DECIMALS.DUST, '0');
  return `${whole.toString()}.${frac.slice(0, digits)}`;
}

const dustFmt = computed(() => fmt(dustBalance.value, 4));
const rateFmt = computed(() => fmt(dustGenerating.value, 4));

const timeToFullLabel = computed(() => {
  if (!isCharging.value) return '';
  const remaining = dustCap.value - dustBalance.value;
  if (remaining <= 0n) return t('midnight.dustFullyCharged');
  const secs = Number(remaining / dustGenerating.value);
  if (!Number.isFinite(secs) || secs <= 0) return '';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `~${d}d ${h}h`;
  if (h > 0) return `~${h}h ${m}m`;
  return `~${m}m`;
});

/** The fee-wallet picker, reachable from the strip under the battery. */
const feeWalletOpen = ref(false);
const sponsorRevision = ref(0);

/**
 * Force the strip to re-read after the dialog writes. The strip owns its own
 * load, so bumping its key is the cheapest way to make it honest immediately
 * rather than on the next wallet switch.
 */
function onSponsorSaved(): void {
  feeWalletOpen.value = false;
  // The dialog has already written the link; bump so the strip re-reads it
  // immediately instead of waiting for a wallet switch.
  sponsorRevision.value += 1;
}
</script>

<style scoped>
/* Background/border/radius come from the shared .glass-liquid material
   (sidepanel imports shared/styles/liquid-glass.css). */
.mini-dust {
  margin: 0 16px 12px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.mini-dust__row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.mini-dust__label {
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--g-text-a50);
  display: flex;
  align-items: center;
}

.mini-dust__value {
  font-family: 'Roboto Mono', monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--g-text-1);
  font-variant-numeric: tabular-nums;
}

.is-charging .mini-dust__value,
.is-full .mini-dust__value {
  color: var(--g-dust-gold-hi);
}

/* Metadata, as on the dashboard: g-text-3 with the amber pause glyph in front. */
.mini-dust__estimate {
  color: var(--g-text-3);
}

.mini-dust__pct {
  color: var(--g-text-a45);
  font-weight: 500;
}

.mini-dust__bar {
  position: relative;
  height: 12px;
  border-radius: 5px;
  background: var(--g-navy-well-55);
  border: 1px solid rgba(236, 201, 133, 0.12);
  overflow: hidden;
}

.mini-dust__fill {
  position: absolute;
  inset: 0 auto 0 0;
  height: 100%;
  border-radius: 4px 0 0 4px;
  background: linear-gradient(90deg, #2E1065 0%, #7C3AED 45%, #C4A7FC 72%, #ecc985 100%);
  transition: width 0.9s cubic-bezier(0.22, 1, 0.36, 1);
}

.is-full .mini-dust__fill {
  border-radius: 4px;
  background: linear-gradient(90deg, #2E1065 0%, #9D7BEA 55%, #ffe9b2 100%);
}

.mini-dust__divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgba(236, 201, 133, 0.45);
  transition: background 0.4s ease;
}

.mini-dust__divider--covered {
  background: rgba(0, 0, 0, 0.38); /* theme-invariant: a line drawn on the fixed DUST gradient fill */
}

.mini-dust__sub {
  font-size: 10px;
  color: var(--g-text-a45);
  font-family: 'Roboto Mono', monospace;
}

.mini-dust__pending {
  color: var(--g-warning);
}

@media (prefers-reduced-motion: reduce) {
  .mini-dust__fill { transition: none; }
  .mini-dust__divider { transition: none; }
}
</style>