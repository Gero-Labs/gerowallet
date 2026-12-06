<template>
  <!-- The staking card for a wallet that is not staking yet, so every state has one (it was shown only once delegated). -->
  <section class="ssc glass-panel" :aria-labelledby="titleId" data-test="staking-start-card">
    <div class="ssc__col glass-tier">
      <h2 :id="titleId" class="t-label ssc__eyebrow">{{ $t('staking.yourStaking') }}</h2>
      <div class="ssc__head">
        <p class="t-body-lg ssc__title">{{ $t('staking.notStakingYet') }}</p>
        <p class="t-body-sm ssc__text">{{ $t('staking.notStakingYetDesc') }}</p>
      </div>
      <dl class="ssc__tiles">
        <div class="glass-tier ssc__tile">
          <dt class="t-label">{{ $t('staking.wouldStake') }}</dt>
          <dd class="g-num">{{ balanceText }}</dd>
        </div>
        <div class="glass-tier ssc__tile">
          <dt class="t-label">{{ $t('staking.depositFee') }}</dt>
          <dd class="g-num">{{ depositText }}</dd>
        </div>
      </dl>
      <p class="t-caption ssc__note">{{ $t('staking.depositReturned') }}</p>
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
      <span class="t-label">{{ $t('staking.whenRewardsStart') }}</span>
      <template v-if="timeline">
        <h3 class="t-heading ssc__title" data-test="staking-start-first-reward">{{ $t('staking.firstRewardInDays', { days: timeline.daysToFirstReward }) }}</h3>
        <p class="t-body-sm ssc__text">{{ $t('staking.timelineDesc') }}</p>
        <ol class="ssc__timeline">
          <li v-for="step in steps" :key="step.key" class="ssc__step" :class="{ 'ssc__step--now': step.now }">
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
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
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
  const amount = walletStore.account?.controlled_amount;
  return amount ? filters.toCurrency(amount, false, 2, currency.value, '', true) : '—';
});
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

const dateText = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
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

<style scoped lang="scss">
.ssc { padding: var(--g-s-3); display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: var(--g-s-4); }
.ssc__col { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-3); min-width: 0; }
.ssc__eyebrow, .ssc__title, .ssc__text, .ssc__note { margin: 0; }
.ssc__head { display: flex; flex-direction: column; gap: var(--g-s-1); }
.ssc__tiles { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--g-s-3); }
.ssc__tile { padding: var(--g-s-3) var(--g-s-4); display: flex; flex-direction: column; gap: var(--g-s-1); }
.ssc__tile dd { margin: 0; font-size: 16px; font-weight: 600; color: var(--g-text-1); }
.ssc__actions { display: flex; flex-wrap: wrap; gap: var(--g-s-3); }
.ssc__timeline { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.ssc__step { position: relative; padding: var(--g-s-5) var(--g-s-2) 0 0; display: flex; flex-direction: column; gap: var(--g-s-1); }
.ssc__step::before { content: ""; position: absolute; top: 6px; left: 0; right: 0; height: 2px; background: var(--g-hairline-2); }
.ssc__step:last-child::before { right: auto; width: 0; }
.ssc__step::after { content: ""; position: absolute; top: 0; left: 0; width: 14px; height: 14px; border-radius: var(--g-r-pill); background: var(--g-raised); border: 2px solid var(--g-hairline-3); box-sizing: border-box; }
.ssc__step--now::after { border-color: var(--g-accent); }
.ssc__step-k { font-size: 13px; font-weight: 550; color: var(--g-text-1); }
@media (max-width: 900px) {
  .ssc { grid-template-columns: minmax(0, 1fr); }
  .ssc__timeline { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: var(--g-s-3); }
}
</style>
