<template>
  <!-- Funds reported at the wallet's address that the wallet has not yet proven exist on chain
       (utxoProofGate.ts, issue 1515). They are left out of the balance and of every send until
       the transaction that created them is checked, or until the user chooses to spend them
       anyway: no Gero server being slow or down may keep a user from their funds. The worker
       decides which outputs that covers (never one its proof contradicted); this only asks. -->
  <div v-if="funds.count > 0 || accepted.count > 0" class="unconfirmed-funds">
    <GNote v-if="funds.count > 0" tone="warning" icon="mdi-clock-outline" role="status" data-test="unconfirmed-funds-note">
      <template v-if="!confirming">
        {{ $t(funds.units.length > 0 ? 'wallet.unconfirmedFunds.noteTokens' : 'wallet.unconfirmedFunds.note', { amount }) }}
        <div v-if="acceptable.count > 0" class="unconfirmed-funds__actions">
          <GButton tier="tertiary" compact data-test="unconfirmed-spend-anyway" @click="askToSpend()">
            {{ $t('wallet.unconfirmedFunds.spendAnyway') }}
          </GButton>
        </div>
      </template>
      <div v-else ref="confirmEl" role="group" :aria-label="$t('wallet.unconfirmedFunds.confirmTitle')" data-test="unconfirmed-confirm">
        <strong>{{ $t('wallet.unconfirmedFunds.confirmTitle') }}</strong>
        <p class="unconfirmed-funds__text">
          {{ $t(acceptable.units.length > 0 ? 'wallet.unconfirmedFunds.confirmBodyTokens' : 'wallet.unconfirmedFunds.confirmBody', { amount: acceptableAmount }) }}
        </p>
        <p class="unconfirmed-funds__text">{{ $t('wallet.unconfirmedFunds.confirmRisk') }}</p>
        <div class="unconfirmed-funds__actions">
          <GButton tier="tertiary" compact :disabled="busy" data-test="unconfirmed-cancel" @click="cancel()">
            {{ $t('common.cancel') }}
          </GButton>
          <GButton tier="secondary" compact :loading="busy" data-test="unconfirmed-confirm-spend" @click="spend()">
            {{ $t('wallet.unconfirmedFunds.spendAnyway') }}
          </GButton>
        </div>
      </div>
    </GNote>
    <!-- Funds the user chose to spend before their proof: in the balance, and still being checked. -->
    <GNote v-if="accepted.count > 0" tone="warning" icon="mdi-alert-circle-outline" role="status" data-test="unconfirmed-accepted-note">
      {{ $t(accepted.units.length > 0 ? 'wallet.unconfirmedFunds.acceptedTokens' : 'wallet.unconfirmedFunds.accepted', { amount: acceptedAmount }) }}
      <div class="unconfirmed-funds__actions">
        <GButton tier="tertiary" compact :loading="busy" data-test="unconfirmed-leave-out" @click="leaveOut()">
          {{ $t('wallet.unconfirmedFunds.leaveOut') }}
        </GButton>
      </div>
    </GNote>
    <GNote v-if="error" tone="error" role="alert" data-test="unconfirmed-error">{{ $t(error) }}</GNote>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import GNote from '@/shared/components/GNote.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import type { FundsSummary, UnconfirmedFunds } from '@/chrome/utxoProofGate';
import { walletStore, totalUnconfirmedLovelace } from '@/stores/walletStore';
import { formatAda } from '@/shared/utils/format';

const NONE: FundsSummary = { count: 0, lovelace: '0', units: [] };

const funds = computed<UnconfirmedFunds>(() => walletStore.unconfirmedFunds ?? NONE);
/** The waiting part the worker would accept: all of it, less what a proof contradicted. */
const acceptable = computed(() => funds.value.acceptable ?? NONE);
/** What the user already chose to spend before its proof. */
const accepted = computed(() => funds.value.accepted ?? NONE);

function adaOf(summary: FundsSummary): string {
  try {
    return formatAda(BigInt(summary.lovelace || '0'));
  } catch {
    return formatAda(0);
  }
}
const amount = computed(() => formatAda(totalUnconfirmedLovelace()));
const acceptableAmount = computed(() => adaOf(acceptable.value));
const acceptedAmount = computed(() => adaOf(accepted.value));

const confirming = ref(false);
const busy = ref(false);
/** An i18n key, or null. */
const error = ref<string | null>(null);
const confirmEl = ref<HTMLElement | null>(null);

// Nothing left to accept (proven meanwhile, or contradicted): the question no longer applies.
watch(() => acceptable.value.count, (count) => {
  if (count === 0) confirming.value = false;
});

function askToSpend(): void {
  error.value = null;
  confirming.value = true;
  // Keyboard and screen-reader users land on the question, at Cancel.
  void nextTick(() => confirmEl.value?.querySelector('button')?.focus());
}

function cancel(): void {
  confirming.value = false;
  error.value = null;
}

/** Resolves null when the worker did it, otherwise the i18n key of what to say. */
async function ask(data: Record<string, unknown>): Promise<string | null> {
  try {
    const reply = (await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.SPEND_UNCONFIRMED_FUNDS, data })) as
      { data?: { success?: boolean; error?: string } } | undefined;
    if (reply?.data?.success) return null;
    return reply?.data?.error === 'CHANGED' ? 'wallet.unconfirmedFunds.changed' : 'wallet.unconfirmedFunds.failed';
  } catch {
    return 'wallet.unconfirmedFunds.failed';
  }
}

async function spend(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  // What this screen showed. The worker accepts nothing when what waits is no longer this.
  const { count, lovelace, units } = acceptable.value;
  error.value = await ask({ action: 'spend', seen: { count, lovelace, units: [...units] } });
  busy.value = false;
  confirming.value = false;
}

async function leaveOut(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = await ask({ action: 'leaveOut' });
  busy.value = false;
}
</script>

<style scoped lang="scss">
.unconfirmed-funds {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.unconfirmed-funds__text {
  margin: var(--g-s-1) 0 0;
}

.unconfirmed-funds__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  margin-top: var(--g-s-2);
}
</style>
