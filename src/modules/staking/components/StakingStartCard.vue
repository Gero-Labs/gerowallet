<template>
  <!-- The staking card for a wallet that is not staking yet, so every state has one (it was shown only once delegated). -->
  <section class="ssc glass-panel" :aria-labelledby="titleId" data-test="staking-start-card">
    <div class="ssc__col">
      <h2 :id="titleId" class="t-label ssc__eyebrow">{{ $t('staking.yourStaking') }}</h2>
      <div class="ssc__head">
        <p class="t-heading ssc__title">{{ $t('staking.notStakingYet') }}</p>
        <p class="t-body-sm ssc__text">{{ $t('staking.notStakingYetDesc') }}</p>
      </div>
      <dl class="ssc__tiles">
        <div class="ssc__tile">
          <dt class="t-label">{{ $t('staking.wouldStake') }}</dt>
          <dd class="g-num t-title">{{ balanceText }}</dd>
        </div>
        <div v-if="showDeposit" class="ssc__tile" data-test="staking-start-deposit">
          <dt class="t-label">{{ $t('staking.depositFee') }}</dt>
          <dd class="g-num t-title">{{ depositText }}</dd>
        </div>
      </dl>
      <p v-if="showDeposit" class="t-caption ssc__note">{{ $t('staking.depositReturned') }}</p>
      <div class="ssc__actions">
        <GButton v-if="geroPool" tier="primary" :loading="pending" :disabled="pending" data-test="staking-start-gero" @click="emit('stake-gero')">
          {{ $t('staking.stakeWithGero') }}
        </GButton>
        <GButton :tier="geroPool ? 'secondary' : 'primary'" data-test="staking-start-choose" @click="emit('choose')">
          {{ $t('staking.choosePool') }}
        </GButton>
      </div>
    </div>

    <div class="ssc__col glass-tier">
      <span class="t-label ssc__clock"><v-icon size="16" aria-hidden="true">mdi-clock-outline</v-icon>{{ $t('staking.whenRewardsStart') }}</span>
      <template v-if="timeline">
        <h3 class="t-heading ssc__title" data-test="staking-start-first-reward">{{ $t('staking.firstRewardInDays', { days: timeline.daysToFirstReward }) }}</h3>
        <p class="t-body-sm ssc__text">{{ $t('staking.timelineDesc') }}</p>
        <ol class="ssc__timeline">
          <li v-for="step in steps" :key="step.key" class="ssc__step" :aria-current="step.now ? 'step' : undefined" :class="{ 'ssc__step--now': step.now }">
            <span class="ssc__step-k">{{ $t(step.labelKey) }}</span>
            <span class="t-caption">{{ $t('staking.timelineWhen', { epoch: step.epoch, date: step.date }) }}</span>
          </li>
        </ol>
      </template>
      <p v-else class="t-body-sm ssc__text">{{ $t('staking.timelineDesc') }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { networkStore, isBitcoinTip } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { delegatedStakeLovelace } from '@/shared/utils/delegatedStake';
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
import { getStakeRegistrationState } from '@/shared/utils/stakeRegistration';
import i18n from '@/plugins/i18n';
import { localeTag } from '@/plugins/i18n.config';
import { stakingTimeline } from '@/modules/staking/stakingTimeline';

defineOptions({ name: 'StakingStartCard' });

defineProps<{
  /** The network has a Gero pool to offer. */
  geroPool: boolean;
  /** A delegation to the Gero pool is being built. */
  pending?: boolean;
}>();
const emit = defineEmits<{ (e: 'stake-gero'): void; (e: 'choose'): void }>();

const titleId = useId();
const MAINNET_EPOCH_SLOTS = 432000;
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => { timer = setInterval(() => { now.value = Date.now(); }, 60_000); });
onUnmounted(() => { if (timer) clearInterval(timer); });

const currency = computed(() => networks.resolveCurrencySymbol(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network));
const balanceText = computed(() => {
  // Delegating stakes everything under the stake key, locked UTxOs included.
  const amount = delegatedStakeLovelace(walletStore.account);
  return amount ? filters.toCurrency(amount, false, 2, currency.value, '', true) : '—';
});
// Registration can predate a pool choice, for example after vote delegation.
const showDeposit = computed(() => getStakeRegistrationState(walletStore.account) === false);
const depositText = computed(() => {
  const deposit = networkStore.epochParams?.stakeKeyDeposit;
  return deposit ? filters.toCurrency(String(deposit), false, 0, currency.value, '', true) : '—';
});

const timeline = computed(() => {
  const tip = networkStore.tip;
  if (!tip || isBitcoinTip(tip)) return null;
  const genesis = (networkStore.genesis ?? {}) as Record<string, unknown>;
  return stakingTimeline({
    epoch: Number(tip.epoch),
    epochSlot: Number(tip.epoch_slot),
    epochSlots: Number(genesis['epochlength']) || MAINNET_EPOCH_SLOTS,
    slotSeconds: Number(genesis['slotlength']) || 1,
    nowMs: now.value,
    tipTimeMs: tip.time ? Number(tip.time) : undefined,
  });
});

const dateText = (ms: number): string => new Date(ms).toLocaleDateString(localeTag(i18n.locale), { month: 'short', day: 'numeric' });
const steps = computed(() => {
  const t = timeline.value;
  if (!t) return [];
  return [
    { key: 'delegate', labelKey: 'staking.timelineDelegate', epoch: t.delegate.epoch, date: dateText(t.delegate.at), now: true },
    { key: 'snapshot', labelKey: 'staking.timelineSnapshot', epoch: t.snapshot.epoch, date: dateText(t.snapshot.at), now: false },
    { key: 'earning', labelKey: 'staking.timelineEarning', epoch: t.earning.epoch, date: dateText(t.earning.at), now: false },
    { key: 'reward', labelKey: 'staking.timelineFirstReward', epoch: t.firstReward.epoch, date: dateText(t.firstReward.at), now: false },
  ];
});
</script>

<style scoped>
.ssc {
  --g-inset: var(--g-s-3);
  padding: var(--g-inset);
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: var(--g-s-3);
  container-type: inline-size;
}

.ssc__col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-5);
  overflow-wrap: anywhere;
}

.ssc__col.glass-tier { border-radius: var(--g-r-in, var(--g-r-control)); }
.ssc__eyebrow, .ssc__title, .ssc__text, .ssc__note, .ssc__tiles { margin: 0; }
.ssc__title { text-wrap: balance; line-height: 1.25; }
.ssc__head, .ssc__tile { display: grid; gap: var(--g-s-1); }
.ssc__tiles, .ssc__actions { display: flex; flex-wrap: wrap; gap: var(--g-s-3); }
.ssc__tile { flex: 1 1 9rem; min-width: 0; align-content: start; }
.ssc__tile dd { margin: 0; line-height: 1.25; }
.ssc__actions { margin-top: auto; }

.ssc__timeline {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  list-style: none;
  padding: 0;
  margin: auto 0 0;
}

.ssc__step {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-5) var(--g-s-2) 0 0;
}

.ssc__step:not(:last-child)::before {
  content: "";
  position: absolute;
  inset: 6px 0 auto;
  height: 2px;
  background: var(--g-hairline-2);
}

.ssc__step::after {
  content: "";
  position: absolute;
  inset: 0 auto auto 0;
  width: 14px;
  height: 14px;
  border-radius: var(--g-r-pill);
  background: var(--g-raised);
  border: 2px solid var(--g-hairline-3);
  box-sizing: border-box;
}

.ssc__step--now::after {
  background: var(--g-accent);
  border-color: var(--g-surface);
  box-shadow: 0 0 0 1px var(--g-accent);
}

.ssc__step .t-caption { text-wrap: balance; }
.ssc__step-k { font-size: 13px; font-weight: 600; color: var(--g-text-1); }
.ssc__clock { display: flex; align-items: center; gap: var(--g-s-2); }
.ssc__clock .v-icon, .ssc__step--now .ssc__step-k { color: var(--g-accent); }
.ssc .t-label, .ssc__step .t-caption, .ssc__note { color: var(--g-text-2); }

@container (max-width: 850px) {
  .ssc__col { grid-column: 1 / -1; padding: var(--g-s-3); }
}

@container (max-width: 540px) {
  .ssc__tile { display: flex; align-items: baseline; justify-content: space-between; gap: var(--g-s-2); flex-basis: 100%; }
  .ssc__tile dd { font-size: 18px; text-align: right; }
  .ssc__timeline { grid-template-columns: 1fr; }
  .ssc__step { padding: 0 0 var(--g-s-4) var(--g-s-6); }
  .ssc__step:last-child { padding-bottom: 0; }
  .ssc__step:not(:last-child)::before { inset: 6px auto 0 6px; width: 2px; height: 100%; }
  .ssc__step::after { top: 3px; }
  .ssc__actions .g-btn { flex: 1 1 100%; }
}
</style>
