<template>
  <!-- One height from the form to the review: the buttons never move. -->
  <BaseDialog :is-open="isOpen" size="md" :min-height="560" :loading="busy" :title="$t('gerovault.keyless.request.title', { vault: vaultName })" @close="emit('close')">
    <div class="keyless-request" data-test="keyless-request">
      <section class="keyless-request__form" :aria-label="$t('gerovault.keyless.request.what')">
        <v-text-field v-model="to" :label="$t('gerovault.keyless.request.to')" density="compact" variant="outlined" hide-details="auto" :disabled="busy || review !== null" data-test="keyless-request-to" />
        <v-text-field
          v-model="amount"
          :label="$t('gerovault.keyless.request.amount')"
          suffix="ADA"
          inputmode="decimal"
          density="compact"
          variant="outlined"
          :hint="tokens.length > 0 ? $t('gerovault.send.adaWithTokens') : ''"
          :persistent-hint="tokens.length > 0"
          hide-details="auto"
          :disabled="busy || review !== null"
          data-test="keyless-request-amount"
        />
        <!-- Tokens and NFTs from the vault's holdings (GV-156), one line each, read as the owners' Send reads them. -->
        <ul v-if="tokens.length > 0" class="keyless-request__assets">
          <li v-for="token in tokens" :key="token.id" class="keyless-request__asset" data-test="keyless-request-asset">
            <span class="keyless-request__asset-name">
              <VaultNftImage v-if="assetOf(token.unit).nft" :src="assetOf(token.unit).image" :alt="assetOf(token.unit).name" size="sm" />
              <VaultAssetIcon v-else :src="assetOf(token.unit).image" :label="assetOf(token.unit).ticker || assetOf(token.unit).name" />
              <span class="keyless-request__asset-text">
                <span class="t-body-sm keyless-request__ellipsis">{{ assetOf(token.unit).name }}</span>
                <span class="t-caption gvc-muted">
                  {{ assetOf(token.unit).nft ? $t('gerovault.assets.nft') : $t('gerovault.picker.inVault', { amount: heldText(token) }) }}
                  <template v-if="token.base"> · {{ $t('gerovault.send.baseUnits') }}</template>
                </span>
                <!-- A line with no amount field (an NFT, or a unit the vault no longer holds) says its error here. -->
                <span v-if="assetOf(token.unit).nft && lineErrors[token.id]" class="t-caption text-error" role="alert" data-test="keyless-request-asset-error">{{ lineErrors[token.id] }}</span>
              </span>
            </span>
            <span v-if="assetOf(token.unit).nft" class="t-body-sm g-num keyless-request__fixed">1</span>
            <v-text-field
              v-else
              v-model="token.quantity"
              :label="$t('common.quantity')"
              :suffix="token.base ? '' : assetOf(token.unit).ticker"
              :error-messages="lineErrors[token.id] ?? []"
              :disabled="busy || review !== null"
              variant="outlined"
              density="compact"
              inputmode="decimal"
              autocomplete="off"
              hide-details="auto"
              data-test="keyless-request-asset-amount"
            />
            <GButton tier="tertiary" compact :disabled="busy || review !== null" :aria-label="$t('common.remove')" data-test="keyless-request-asset-remove" @click="removeToken(token.id)">
              <v-icon size="small" aria-hidden="true">mdi-close</v-icon>
            </GButton>
          </li>
        </ul>
        <GButton v-if="assetCount > 0 && !review" tier="secondary" compact class="keyless-request__add" :disabled="busy" data-test="keyless-request-add-assets" @click="pickerOpen = true">
          <v-icon size="small" start aria-hidden="true">mdi-plus</v-icon>{{ $t('gerovault.send.addAssets') }}
        </GButton>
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
        <div class="keyless-request__line keyless-request__line--top" data-test="keyless-request-leaves"><span>{{ $t('gerovault.keyless.request.leaves') }}</span><VaultAssetLines :value="review.leaves" compact /></div>
        <div class="keyless-request__line"><span>{{ $t('gerovault.keyless.request.fee') }}</span><span class="g-num">{{ formatLovelaceAsAda(review.fee) }} ADA</span></div>
        <div class="keyless-request__line"><span>{{ $t('gerovault.keyless.request.signatures') }}</span><span>{{ $t('gerovault.keyless.request.signaturesValue', { threshold: context.threshold, owners: context.owners.length }) }}</span></div>
        <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.request.noSign') }} <strong>{{ $t('gerovault.keyless.enforced') }}</strong></p>
      </section>

      <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="keyless-request-problem">{{ problem }}</GNote>

      <VaultAssetPicker
        v-if="pickerOpen"
        :is-open="pickerOpen"
        :title="$t('gerovault.send.addAssets')"
        :token-rows="pickerTokens"
        :collections="holdings?.nfts ?? []"
        :added="pickerAdded"
        :fiat="fiat"
        @close="pickerOpen = false"
        @add="addAssets($event)"
      />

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
import { computed, reactive, ref, shallowRef } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import { useTranslation } from '@/shared/composables/useTranslation';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { displayLabel } from '@/shared/gerovault';
import { MAX_MEMO_CHARS, MAX_REFERENCE_CHARS, isReference } from '@/shared/gerovault/proposals';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import type { ValueView } from '@/shared/gerovault/decode';
import { summarizeVaultUtxos } from '@/modules/gerovault/detail/balance';
import { useVaultHoldings } from '@/modules/gerovault/assets/useVaultHoldings';
import { exactQuantityText, type FiatFormat } from '@/modules/gerovault/assets/assetDisplay';
import VaultAssetIcon from '@/modules/gerovault/assets/VaultAssetIcon.vue';
import VaultAssetLines from '@/modules/gerovault/assets/VaultAssetLines.vue';
import VaultAssetPicker from '@/modules/gerovault/assets/VaultAssetPicker.vue';
import VaultNftImage from '@/modules/gerovault/assets/VaultNftImage.vue';
import { assetInfoOf, lineDecimals, lineErrorText, lineUnits, moreThanHeldErrors, newTokenLine, type AssetInfo, type TokenDraft } from '@/modules/gerovault/spend/assetLines';
import { reviewBundle } from '@/modules/gerovault/spend/review';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import { buildVaultSpend, parseAdaAmount, readRecipientAddress, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { actsAsScriptDRep } from '@/modules/gerovault/spend/stakeWitness';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { VaultReadContext } from '@/modules/gerovault/spend/vaultSpendContext';

/**
 * A proposer's new request (GV-153, approved canvas "New proposal on a proposer device"): a payment
 * from the vault, in ADA and the vault's tokens and NFTs (GV-156), built here from the vault's read
 * context, reviewed, and sent to the owners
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
/** `leaves`: what the owners' approval sheet will show leaving, read back from the built bundle. */
const review = shallowRef<{ bundle: UnsignedTxBundle; leaves: ValueView; fee: bigint } | null>(null);
const vaultName = computed(() => displayLabel(props.vaultName));
const referenceBad = computed(() => reference.value !== '' && !isReference(reference.value));
const formReady = computed(() => to.value.trim() !== '' && (amount.value.trim() !== '' || tokens.length > 0) && !referenceBad.value);
const { t } = useTranslation();

// What the vault holds (GV-156): from the chain reader's coins at the vault's address. A proposer has
// no spend context, so nothing here reaches a signer; the owners' sheets read the bundle again.
const balance = computed(() => summarizeVaultUtxos(vaultUtxos(props.utxos, props.context)));
const { holdings, meta, convertFiat, currencySymbol } = useVaultHoldings(balance);
const fiat: FiatFormat = { convert: usd => convertFiat(usd), get symbol() { return currencySymbol(); } };
const assetCount = computed(() => (holdings.value?.tokens.filter(row => !row.isNative).length ?? 0) + (holdings.value?.nftCount ?? 0));
const heldByUnit = computed(() => new Map(balance.value.assets.map(asset => [asset.assetId, asset.quantity])));
const assetOf = (unit: string): AssetInfo => assetInfoOf(unit, meta.value.get(unit), heldByUnit.value.get(unit) ?? 0n, holdings.value?.tokens.find(r => r.unit === unit)?.img);
const heldText = (token: TokenDraft) => exactQuantityText(assetOf(token.unit).held, lineDecimals(token));

let nextId = 1;
const tokens = reactive<TokenDraft[]>([]);
const lineErrors = ref<Record<number, string>>({});
const pickerOpen = ref(false);
const pickerTokens = computed(() => (holdings.value?.tokens ?? []).filter(row => !row.isNative));
const pickerAdded = computed(() => new Set(tokens.map(token => token.unit)));

function addAssets(units: readonly string[]): void {
  for (const unit of units) {
    if (!tokens.some(token => token.unit === unit)) tokens.push(newTokenLine(nextId++, unit, meta.value.get(unit), assetOf(unit).nft));
  }
  pickerOpen.value = false;
}
function removeToken(id: number): void {
  const index = tokens.findIndex(token => token.id === id);
  if (index >= 0) tokens.splice(index, 1);
  delete lineErrors.value[id];
}

/** The token lines as base units per asset, or null with each line's error shown beside it. */
function readTokens(): Map<Cardano.AssetId, bigint> | null {
  const errors: Record<string, string> = {};
  const assets = new Map<Cardano.AssetId, bigint>();
  const asked = new Map<string, { units: bigint; lines: string[] }>();
  for (const token of tokens) {
    const units = lineUnits(token, assetOf(token.unit).nft);
    if (units === null) {
      errors[token.id] = lineErrorText(token, t);
      continue;
    }
    const unit = token.unit as Cardano.AssetId;
    assets.set(unit, (assets.get(unit) ?? 0n) + units);
    const total = asked.get(token.unit) ?? { units: 0n, lines: [] };
    asked.set(token.unit, { units: total.units + units, lines: [...total.lines, String(token.id)] });
  }
  Object.assign(errors, moreThanHeldErrors(asked, tokens, assetOf, t));
  lineErrors.value = Object.fromEntries(Object.entries(errors).map(([id, text]) => [Number(id), text]));
  return Object.keys(errors).length === 0 ? assets : null;
}

async function prepare(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    if (!props.protocolParameters || props.currentSlot === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
    const address = readRecipientAddress(to.value, props.context);
    // A token or NFT the vault does not hold, or more of it than it holds, is refused before anything is built.
    const assets = readTokens();
    if (!assets) return;
    // With tokens and no ADA typed: the minimum the output needs, as an owner's Send.
    const lovelace = amount.value.trim() === '' && assets.size > 0 ? 0n : parseAdaAmount(amount.value);
    const built = await buildVaultSpend({
      context: props.context,
      utxos: vaultUtxos(props.utxos, props.context),
      recipients: [{ address, lovelace, ...(assets.size > 0 ? { assets } : {}) }],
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
    // What leaves, read back from the bundle as each owner's sheet reads it (min-ADA with tokens included).
    const read = await reviewBundle(bundle, props.context, { currentSlot: props.currentSlot, knownVaults: [] });
    // A bundle this device cannot read back is never put in front of the owners, nor shown with a guessed amount.
    if (read.status !== 'ready') throw new VaultSpendError('BUNDLE_INVALID', `The built request reads as ${read.status}`);
    review.value = { bundle, leaves: read.leaves, fee: built.fee };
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
.keyless-request__assets {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.keyless-request__asset {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 9rem auto;
  align-items: center;
  gap: var(--g-s-2);
}
.keyless-request__asset-name {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.keyless-request__asset-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.keyless-request__ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.keyless-request__fixed {
  justify-self: end;
}
.keyless-request__add {
  align-self: flex-start;
}
.keyless-request__line--top {
  align-items: flex-start;
}
.keyless-request__actions {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-2);
  margin-top: auto;
}
</style>
