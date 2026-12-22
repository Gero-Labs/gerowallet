<template>
  <section class="drip" data-test="drip">
    <header class="drip__head">
      <div class="drip__logo"><img :src="logo" :alt="$t('earn.hub.logoAlt', { name: 'DripDropz' })" /></div>
      <div>
        <h2 class="t-title drip__title">DripDropz</h2>
        <p class="t-body drip__muted">{{ $t('earn.drip.subtitle') }}</p>
      </div>
    </header>

    <div v-if="view === 'loading'" class="drip__panel drip__center">
      <v-progress-circular indeterminate size="28" width="3" :aria-label="$t('earn.drip.loading')" />
    </div>

    <div v-else-if="view === 'noStake' || view === 'unavailable' || view === 'error'" class="drip__panel drip__center">
      <p class="t-body">{{ $t(`earn.drip.state.${view}`) }}</p>
      <div class="drip__actions">
        <GButton v-if="view !== 'noStake'" tier="secondary" compact data-test="drip-retry" @click="load()">
          {{ $t('common.tryAgain') }}
        </GButton>
        <GButton tier="tertiary" compact @click="openSite()">
          {{ $t('earn.drip.openSite') }}
          <v-icon size="small" end aria-hidden="true">mdi-open-in-new</v-icon>
        </GButton>
      </div>
    </div>

    <div v-else-if="view === 'list' && result" class="drip__panel">
      <div v-if="result.needsAccount" class="drip__note" data-test="drip-needs-account">
        <p class="t-body">{{ $t('earn.drip.needsAccount') }}</p>
        <GButton tier="secondary" compact @click="openSite()">
          {{ $t('earn.drip.openSite') }}
          <v-icon size="small" end aria-hidden="true">mdi-open-in-new</v-icon>
        </GButton>
      </div>

      <p v-if="result.drops.length === 0" class="t-body drip__muted drip__center" data-test="drip-empty">
        {{ $t('earn.drip.empty') }}
      </p>

      <template v-else>
        <div class="drip__listhead">
          <p class="t-caption drip__muted">{{ $t('earn.drip.choose', { max: MAX_CLAIM_TOKENS }) }}</p>
          <p v-if="result.dailyLimitUsd" class="t-caption drip__muted">
            {{ $t('earn.drip.dailyLimit', { limit: result.dailyLimitUsd, used: result.dailyWithdrawnUsd ?? '0' }) }}
          </p>
        </div>
        <ul class="drip__list">
          <li v-for="drop in result.drops" :key="drop.id">
            <label class="drip__row" :class="{ 'drip__row--on': selected.includes(drop.id) }">
              <input
                type="checkbox"
                class="drip__check"
                :checked="selected.includes(drop.id)"
                :disabled="!selected.includes(drop.id) && selected.length >= MAX_CLAIM_TOKENS"
                :data-test="`drip-drop-${drop.id}`"
                @change="toggle(drop.id)"
              />
              <span class="drip__name">
                <span class="t-body">{{ drop.name }}</span>
                <span v-if="drop.isNew" class="t-caption drip__chip">{{ $t('earn.drip.new') }}</span>
              </span>
              <span class="drip__qty">
                <span class="t-body g-num">{{ drop.quantity }}</span>
                <span v-if="drop.usdValue" class="t-caption drip__muted g-num">{{ $t('earn.drip.usd', { value: drop.usdValue }) }}</span>
              </span>
            </label>
          </li>
        </ul>

        <label class="drip__agree">
          <input v-model="agreed" type="checkbox" class="drip__check" data-test="drip-agree" />
          <i18n-t keypath="earn.drip.agree" tag="span" class="t-caption">
            <template #terms>
              <!-- OX Agent: [javascript-xss-prevention] both hrefs are https URLs on dripdropz.io (parseCheck/httpsUrl) or the fixed site; javascript: and other schemes never reach them -->
              <a :href="result.termsUrl ?? DRIPDROPZ_SITE" target="_blank" rel="noopener noreferrer">{{ $t('earn.drip.terms') }}</a>
            </template>
            <template #privacy>
              <a :href="result.privacyUrl ?? DRIPDROPZ_SITE" target="_blank" rel="noopener noreferrer">{{ $t('earn.drip.privacy') }}</a>
            </template>
          </i18n-t>
        </label>

        <p v-if="problem" class="t-caption drip__warn" role="alert" data-test="drip-problem">{{ problemText(problem) }}</p>

        <GButton
          tier="primary"
          block
          :disabled="!canClaim || !agreed || result.needsAccount"
          :loading="starting"
          data-test="drip-claim"
          @click="startClaim()"
        >
          {{ $t('earn.drip.claim', { count: selected.length }) }}
        </GButton>
      </template>
    </div>

    <div v-else-if="view === 'review' && claim" class="drip__panel" data-test="drip-review">
      <h3 class="t-heading drip__title">{{ $t('earn.drip.review.title') }}</h3>
      <dl class="drip__facts">
        <div><dt>{{ $t('earn.drip.review.send') }}</dt><dd class="g-num">{{ formatAda(claim.paymentLovelace) }}</dd></div>
        <div><dt>{{ $t('earn.drip.review.back') }}</dt><dd class="g-num">{{ formatAda(claim.returnLovelace) }}</dd></div>
        <div><dt>{{ $t('earn.drip.review.fee') }}</dt><dd class="g-num">{{ formatAda(claim.paymentLovelace - claim.returnLovelace) }}</dd></div>
        <div><dt>{{ $t('earn.drip.review.tokens') }}</dt><dd>{{ claim.tokens.map((t) => `${t.quantity} ${t.name}`).join(', ') }}</dd></div>
        <div><dt>{{ $t('earn.drip.review.expires') }}</dt><dd>{{ expiry(claim.expiresAt) }}</dd></div>
      </dl>
      <div class="drip__address">
        <p class="t-caption drip__muted">{{ $t('earn.drip.review.address') }}</p>
        <p class="g-mono drip__mono" data-test="drip-address">{{ claim.paymentAddress }}</p>
      </div>
      <p class="t-caption drip__muted">{{ $t('earn.drip.review.note') }}</p>

      <CardSignSection
        :label="$t('earn.drip.review.sign')"
        :prepare="buildPayment"
        @busy="signing = $event"
        @submitted="paid"
      />
      <GButton tier="tertiary" compact :disabled="signing" data-test="drip-review-back" @click="backToList()">
        {{ $t('common.cancel') }}
      </GButton>
    </div>

    <div v-else-if="view === 'paid' && claim" class="drip__panel drip__center" data-test="drip-paid">
      <v-progress-circular
        v-if="claim.status === 'pending' || claim.status === 'processing'"
        indeterminate size="24" width="3" :aria-label="$t('earn.drip.loading')"
      />
      <p class="t-body">{{ $t(`earn.drip.status.${claim.status}`) }}</p>
      <p v-if="paidTxId" class="t-caption drip__muted g-mono drip__mono">{{ paidTxId }}</p>
      <div class="drip__actions">
        <GButton v-if="claim.status === 'timeout' || claim.status === 'blocked'" tier="tertiary" compact @click="openSite()">
          {{ $t('earn.drip.openSite') }}
          <v-icon size="small" end aria-hidden="true">mdi-open-in-new</v-icon>
        </GButton>
        <GButton tier="secondary" compact data-test="drip-done" @click="load()">{{ $t('common.done') }}</GButton>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { useTranslation } from '@/shared/composables/useTranslation';
import { usePaymentSweep } from '@/shared/composables/usePaymentSweep';
import GButton from '@/shared/components/GButton/GButton.vue';
import CardSignSection from '@/modules/wallet/components/ui/CardSignSection.vue';
import { txOutToNexusOutput } from '@/api/nexus-tx-api';
import { paymentUtxos } from '@/shared/utils/pendingSpends';
import { formatAda } from '@/shared/utils/format';
import { walletStore } from '@/stores/walletStore';
import logo from '@/assets/partners/dripdropz.svg';
import { DRIPDROPZ_SITE, MAX_CLAIM_TOKENS } from './dripdropzModel';
import { useDripDropz, type ClaimProblem } from './useDripDropz';

defineOptions({ name: 'DripDropzClaims' });

const { t } = useTranslation();
const {
  view, result, selected, claim, problem, starting, paidTxId, stakeAddress, canClaim,
  load, toggle, startClaim, confirmBeforePaying, paid, backToList,
} = useDripDropz();
const agreed = ref(false);
const signing = ref(false);
const paymentSweep = usePaymentSweep();

onMounted(() => { void load(); });
// Another wallet (or account) logged in: its drops, not the last one's.
watch(stakeAddress, () => {
  agreed.value = false;
  paymentSweep.reset();
  void load();
});

const PROBLEMS: ReadonlySet<string> = new Set<ClaimProblem>(['TOKENS', 'EXPIRED', 'STATUS', 'INVALID', 'FAILED', 'CHANGED']);

function problemText(code: ClaimProblem): string {
  return t(`earn.drip.problem.${code}`);
}

/**
 * Only the fixed site opens here; the legal links are DripDropz's own pages, held to https on
 * dripdropz.io by the model.
 */
function openSite(): void {
  window.open(DRIPDROPZ_SITE, '_blank', 'noopener,noreferrer');
}

function expiry(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(getLocaleCode(i18n.locale), { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * The claim's payment, built at signing time from the claim as DripDropz has it NOW: if its
 * address, amount or tokens moved since the review, the new figures are shown and nothing is
 * signed. The payment is a plain ADA output; change goes back to this wallet.
 */
async function buildPayment(): Promise<Cardano.Tx> {
  let fresh;
  try {
    fresh = await confirmBeforePaying();
  } catch (error) {
    const code = error instanceof Error && PROBLEMS.has(error.message) ? error.message as ClaimProblem : 'FAILED';
    throw new Error(problemText(code));
  }
  const utxos = paymentUtxos(
    (walletStore.utxos ?? []) as Cardano.Utxo[],
    walletStore.collateral as Cardano.Utxo | null | undefined,
    walletStore.transactions,
  );
  return paymentSweep.build({
    outputs: [txOutToNexusOutput({
      address: fresh.paymentAddress,
      value: { coins: fresh.paymentLovelace as Cardano.Lovelace, assets: new Map() },
    })],
    changeAddress: walletStore.loggedWallet.baseAddress,
  }, utxos, false);
}
</script>

<style lang="scss" scoped>
.drip {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
}
.drip__head {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
}
/* Same control-sized solid tile as the hub's logos. */
.drip__logo {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  padding: var(--g-s-2);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.drip__logo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.drip__title {
  margin: 0;
}
.drip__muted {
  color: var(--g-text-2);
}
.drip__panel {
  @include g-glass-panel(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-5);
  border-radius: var(--g-r-card);
}
.drip__center {
  align-items: center;
  text-align: center;
}
.drip__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--g-s-2);
}
.drip__note {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
}
.drip__listhead {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.drip__list {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.drip__row {
  @include g-glass-tier(false);
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid transparent;
  border-radius: var(--g-r-control);
  cursor: pointer;
}
.drip__row--on {
  border-color: var(--g-accent);
}
.drip__check {
  flex: none;
  width: 16px;
  height: 16px;
  accent-color: var(--g-accent);
}
.drip__name {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.drip__chip {
  padding: 0 var(--g-s-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  color: var(--g-text-2);
}
.drip__qty {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}
.drip__agree {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
}
.drip__warn {
  margin: 0;
  color: var(--g-warning);
}
.drip__facts {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
}
.drip__facts > div {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.drip__facts dt {
  color: var(--g-text-2);
}
.drip__facts dd {
  margin: 0;
  text-align: right;
}
.drip__mono {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
