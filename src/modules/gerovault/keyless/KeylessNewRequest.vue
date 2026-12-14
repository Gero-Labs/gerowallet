<template>
  <!-- One height from the form to the review: the buttons never move. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="560" :loading="busy" :title="$t('gerovault.keyless.request.title', { vault: vaultName })" @close="emit('close')">
    <div class="keyless-request" data-test="keyless-request">
      <section class="keyless-request__form" :aria-label="$t('gerovault.keyless.request.what')">
        <v-text-field v-model="to" :label="$t('gerovault.keyless.request.to')" density="compact" variant="outlined" hide-details="auto" :disabled="busy || review !== null" data-test="keyless-request-to" />
        <v-text-field v-model="amount" :label="$t('gerovault.keyless.request.amount')" suffix="ADA" inputmode="decimal" density="compact" variant="outlined" hide-details="auto" :disabled="busy || review !== null" data-test="keyless-request-amount" />
        <v-text-field v-model="memo" :label="$t('gerovault.keyless.request.memo')" density="compact" variant="outlined" hide-details="auto" :counter="MAX_MEMO_CHARS" :maxlength="MAX_MEMO_CHARS" :disabled="busy || review !== null" data-test="keyless-request-memo" />
        <v-text-field
          v-model="reference"
          :label="$t('gerovault.keyless.request.reference')"
          density="compact"
          variant="outlined"
          hide-details="auto"
          :maxlength="MAX_REFERENCE_CHARS"
          :error-messages="referenceBad ? [$t('gerovault.proposals.send.referenceInvalid')] : []"
          :disabled="busy || review !== null"
          data-test="keyless-request-reference"
        />
        <p class="t-caption gvc-muted">{{ $t('gerovault.keyless.request.private') }}</p>
        <PublicMessageField v-if="!review" v-model="publicMessage" vault :disabled="busy" />
      </section>

      <section v-if="review" class="glass-tier keyless-request__review" data-test="keyless-request-review">
        <span class="t-label">{{ $t('gerovault.keyless.request.reviewTitle') }}</span>
        <PublicMessage :lines="messageLines(publicMessage)" context="draft" />
        <div class="keyless-request__line"><span>{{ $t('gerovault.keyless.request.leaves') }}</span><span class="g-num">{{ formatLovelaceAsAda(review.leaves) }} ADA</span></div>
        <div class="keyless-request__line"><span>{{ $t('gerovault.keyless.request.fee') }}</span><span class="g-num">{{ formatLovelaceAsAda(review.fee) }} ADA</span></div>
        <div class="keyless-request__line"><span>{{ $t('gerovault.keyless.request.signatures') }}</span><span>{{ $t('gerovault.keyless.request.signaturesValue', { threshold: context.threshold, owners: context.owners.length }) }}</span></div>
        <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.request.noSign') }} <strong>{{ $t('gerovault.keyless.enforced') }}</strong></p>
      </section>

      <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="keyless-request-problem">{{ problem }}</GNote>

      <div class="keyless-request__actions">
        <GButton tier="secondary" :disabled="busy" data-test="keyless-request-back" @click="back()">{{ $t('common.back') }}</GButton>
        <GButton v-if="!review" tier="primary" :loading="busy" :disabled="!formReady" data-test="keyless-request-review-button" @click="prepare()">{{ $t('gerovault.keyless.request.review') }}</GButton>
        <GButton v-else tier="primary" :loading="busy" data-test="keyless-request-send" @click="send()">{{ $t('gerovault.keyless.request.send') }}</GButton>
      </div>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import PublicMessageField from '@/shared/components/PublicMessageField.vue';
import PublicMessage from '@/shared/components/PublicMessage.vue';
import { messageLines } from '@/shared/utils/cip20';
import { computed, ref, shallowRef } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { displayLabel } from '@/shared/gerovault';
import { MAX_MEMO_CHARS, MAX_REFERENCE_CHARS, isReference } from '@/shared/gerovault/proposals';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import { buildVaultSpend, parseAdaAmount, readRecipientAddress, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { actsAsScriptDRep } from '@/modules/gerovault/spend/stakeWitness';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { VaultReadContext } from '@/modules/gerovault/spend/vaultSpendContext';

/**
 * A proposer's new request (GV-153, approved canvas "New proposal on a proposer device"): a payment
 * in ADA from the vault, built here from the vault's read context, reviewed, and sent to the owners
 * as a request. This device holds no vault key: it signs nothing, and every owner reviews the request
 * on their own device. The worker checks the bundle again and holds a proposer to its open limit.
 */
const props = defineProps<{
  isOpen: boolean;
  context: VaultReadContext;
  vaultName: string;
  utxos: readonly Cardano.Utxo[];
  txCbor: TxCborSource;
  protocolParameters: Parameters<typeof buildVaultSpend>[0]['protocolParameters'] | null;
  currentSlot: number | null;
  /** Hands the bundle to the worker (`proposalClient.propose`). Throws a client error. */
  propose: (input: { bundle: UnsignedTxBundle; memo: string; reference?: string }) => Promise<unknown>;
  /** Holds the request to the vault's release cap (mainnet), as an owner's Send is. Null: allowed. */
  capCheck?: (bundle: UnsignedTxBundle) => Promise<string | null>;
  /** The text of a failed request (`proposalErrorText`). */
  errorText: (error: unknown) => string;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'sent'): void }>();

const to = ref('');
const amount = ref('');
const memo = ref('');
const publicMessage = ref('');
const reference = ref('');
const busy = ref(false);
const problem = ref<string | null>(null);
const review = shallowRef<{ bundle: UnsignedTxBundle; leaves: bigint; fee: bigint } | null>(null);
const vaultName = computed(() => displayLabel(props.vaultName));
const referenceBad = computed(() => reference.value !== '' && !isReference(reference.value));
const formReady = computed(() => to.value.trim() !== '' && amount.value.trim() !== '' && !referenceBad.value);

async function prepare(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    if (!props.protocolParameters || props.currentSlot === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
    const address = readRecipientAddress(to.value, props.context);
    const lovelace = parseAdaAmount(amount.value);
    const built = await buildVaultSpend({
      context: props.context,
      utxos: vaultUtxos(props.utxos, props.context),
      recipients: [{ address, lovelace }],
      publicMessage: publicMessage.value,
      protocolParameters: props.protocolParameters,
      currentSlot: props.currentSlot,
    });
    const bundle = await createUnsignedBundle(props.context, built, props.txCbor);
    // A proposer prepares no DRep act (the worker refuses it too): it knows no owner's DRep key.
    if (actsAsScriptDRep(bundle.bodyCbor)) throw new VaultSpendError('BUNDLE_INVALID', 'drep');
    const capped = props.capCheck ? await props.capCheck(bundle) : null;
    if (capped) {
      problem.value = capped;
      return;
    }
    review.value = { bundle, leaves: lovelace, fee: built.fee };
  } catch (error) {
    problem.value = props.errorText(error);
  } finally {
    busy.value = false;
  }
}

/** Back from the review edits the request again; from the form it closes. Either way an old error goes. */
function back(): void {
  problem.value = null;
  if (review.value) review.value = null;
  else emit('close');
}

async function send(): Promise<void> {
  const ready = review.value;
  if (busy.value || !ready) return;
  busy.value = true;
  problem.value = null;
  try {
    await props.propose({ bundle: ready.bundle, memo: memo.value, ...(reference.value ? { reference: reference.value } : {}) });
    emit('sent');
    emit('close');
  } catch (error) {
    problem.value = props.errorText(error);
  } finally {
    busy.value = false;
  }
}

</script>

<style scoped>
.keyless-request {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  min-height: 100%;
}
.keyless-request p {
  margin: 0;
}
.keyless-request__form {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.keyless-request__review {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}
.keyless-request__line {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-2);
  padding-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
}
.keyless-request__actions {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-2);
  margin-top: auto;
}
</style>
