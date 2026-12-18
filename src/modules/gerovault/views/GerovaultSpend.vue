<template>
  <div class="gerovault-spend">
    <header class="gerovault-spend__header">
      <div class="gerovault-spend__heading">
        <GButton tier="tertiary" compact :to="{ name: GEROVAULT_VAULT_ROUTE, params: { vaultId } }">
          <v-icon size="small" start aria-hidden="true">mdi-chevron-left</v-icon>{{ $t('common.back') }}
        </GButton>
        <h1 class="t-title">{{ $t('gerovault.spend.title') }}</h1>
        <p v-if="ready && ready.context.name !== undefined" class="t-body-sm gerovault-spend__vault-name">{{ displayLabel(ready.context.name) }}</p>
      </div>
      <DetailsToggle v-if="ready" v-model="detailsOn" :peeking="peeking" />
    </header>

    <section v-if="load.status === 'loading'" class="glass-panel gerovault-spend__panel" aria-busy="true">
      <EmptyState icon="mdi-safe" :message="$t('gerovault.spend.loading')" />
    </section>

    <section v-else-if="load.status === 'unavailable'" class="glass-panel gerovault-spend__panel" data-test="spend-unavailable">
      <EmptyState icon="mdi-bank-transfer-out" :message="$t(unavailableKey(load.reason))" />
    </section>

    <template v-else-if="ready">
      <!-- 1. Propose: recipients and what each gets (GV-99, GV-100), with the proposal so far beside it. -->
      <div v-if="phase === 'form'" class="gerovault-spend__compose">
        <section class="glass-panel gerovault-spend__panel gerovault-spend__main" data-test="spend-form">
          <div class="gerovault-spend__balance">
            <span class="t-label">{{ $t('gerovault.spend.balance') }}</span>
            <ErrorState v-if="utxoError" :message="$t('gerovault.spend.error.utxos')" retryable @retry="loadUtxos()" />
            <template v-else-if="utxos">
              <VaultValue v-if="detailsVisible" :value="balance" details />
              <template v-else>
                <span class="t-body g-num gerovault-spend__strong" data-test="spend-balance-ada">{{ $t('gerovault.spend.ada', { amount: adaText(balance.lovelace) }) }}</span>
                <span v-if="assetCount > 0" class="t-caption gerovault-spend__muted" data-test="spend-balance-assets">
                  {{ $t('gerovault.send.balanceAssets', { tokens: pickerTokens.length, nfts: holdings?.nftCount ?? 0 }) }}
                </span>
              </template>
              <p class="t-caption gerovault-spend__hint">{{ $t('gerovault.spend.balanceNote') }}</p>
            </template>
            <v-progress-linear v-else indeterminate color="primary" :aria-label="$t('gerovault.spend.loading')" />
          </div>

          <GNote v-if="rebuilt" icon="mdi-refresh" role="status" data-test="rebuild-note">{{ $t('gerovault.proposals.rebuild.note') }}</GNote>
          <!-- A form somebody already typed into is not overwritten: the earlier proposal is offered, once. -->
          <GNote v-else-if="rebuildOffer" icon="mdi-refresh" role="status" data-test="rebuild-offer">
            {{ $t('gerovault.proposals.rebuild.offer') }}
            <span class="gerovault-spend__offer">
              <GButton tier="secondary" compact data-test="rebuild-offer-use" @click="useRebuildOffer()">{{ $t('gerovault.proposals.rebuild.use') }}</GButton>
              <GButton tier="tertiary" compact data-test="rebuild-offer-keep" @click="dismissRebuildOffer()">{{ $t('gerovault.proposals.rebuild.keep') }}</GButton>
            </span>
          </GNote>
          <form class="gerovault-spend__form" novalidate @submit.prevent="build()">
            <fieldset v-for="(recipient, i) in recipients" :key="recipient.id" class="gerovault-spend__recipient" data-test="recipient">
              <legend class="t-label">{{ $t('gerovault.spend.recipient', { n: i + 1 }) }}</legend>
              <VaultRecipientField
                :model-value="recipient.recipient"
                :context="recipientContext"
                :mainnet="ready.context.network === 'mainnet'"
                :contacts="contacts"
                :vaults="otherVaults"
                :error="fieldErrors[`${recipient.id}.address`]"
                @update:model-value="setRecipient(recipient, $event)"
                @save-contact="saveContact"
              />
              <v-text-field
                v-model="recipient.ada"
                :label="$t('gerovault.spend.amountAda')"
                :hint="recipient.tokens.length > 0 ? $t('gerovault.send.adaWithTokens') : ''"
                :persistent-hint="recipient.tokens.length > 0"
                :error-messages="fieldErrors[`${recipient.id}.ada`]"
                variant="outlined"
                density="compact"
                inputmode="decimal"
                autocomplete="off"
                hide-details="auto"
                data-test="recipient-ada"
              />
              <!-- Tokens and NFTs, one line each: amounts in display units, an NFT is one. -->
              <ul v-if="recipient.tokens.length > 0" class="gerovault-spend__assets">
                <li v-for="token in recipient.tokens" :key="token.id" class="gerovault-spend__asset" data-test="recipient-asset">
                  <span class="gerovault-spend__asset-name">
                    <VaultNftImage v-if="assetOf(token.unit).nft" :src="assetOf(token.unit).image" :alt="assetOf(token.unit).name" size="sm" />
                    <VaultAssetIcon v-else :src="assetOf(token.unit).image" :label="assetOf(token.unit).ticker || assetOf(token.unit).name" />
                    <span class="gerovault-spend__asset-text">
                      <span class="t-body-sm gerovault-spend__strong gerovault-spend__ellipsis">{{ assetOf(token.unit).name }}</span>
                      <span class="t-caption gerovault-spend__muted">
                        {{ assetOf(token.unit).nft ? $t('gerovault.assets.nft') : $t('gerovault.picker.inVault', { amount: heldText(token) }) }}
                        <template v-if="token.base"> · {{ $t('gerovault.send.baseUnits') }}</template>
                      </span>
                      <span v-if="busyAssets.get(token.unit)" class="t-caption gerovault-spend__busy" data-test="recipient-asset-busy">
                        {{ $t('gerovault.picker.busy', { name: busyAssets.get(token.unit) }) }}
                      </span>
                    </span>
                  </span>
                  <span v-if="assetOf(token.unit).nft" class="t-body-sm g-num gerovault-spend__fixed" data-test="recipient-asset-fixed">1</span>
                  <v-text-field
                    v-else
                    v-model="token.quantity"
                    :label="$t('common.quantity')"
                    :suffix="token.base ? '' : assetOf(token.unit).ticker"
                    :error-messages="fieldErrors[`${recipient.id}.${token.id}`]"
                    variant="outlined"
                    density="compact"
                    inputmode="decimal"
                    autocomplete="off"
                    hide-details="auto"
                    data-test="recipient-asset-amount"
                  />
                  <span class="gerovault-spend__asset-actions">
                    <GButton v-if="!assetOf(token.unit).nft" tier="tertiary" compact data-test="recipient-asset-max" @click="fillMax(recipient, token)">{{ $t('common.max') }}</GButton>
                    <GButton tier="tertiary" compact :aria-label="$t('common.remove')" @click="removeToken(recipient, token.id)">
                      <v-icon size="small" aria-hidden="true">mdi-close</v-icon>
                    </GButton>
                  </span>
                </li>
              </ul>
              <div class="gerovault-spend__row-actions">
                <GButton v-if="assetCount > 0" tier="secondary" compact data-test="recipient-add-assets" @click="pickerFor = recipient.id">
                  <v-icon size="small" start aria-hidden="true">mdi-plus</v-icon>{{ $t('gerovault.send.addAssets') }}
                </GButton>
                <GButton v-if="recipients.length > 1" tier="tertiary" compact @click="removeRecipient(recipient.id)">
                  {{ $t('common.remove') }}
                </GButton>
              </div>
            </fieldset>

            <GButton tier="secondary" compact class="gerovault-spend__add" @click="addRecipient()">
              <v-icon size="small" start aria-hidden="true">mdi-plus</v-icon>{{ $t('gerovault.spend.addRecipient') }}
            </GButton>

            <PublicMessageField v-model="publicMessage" vault :disabled="building" />
            <p class="t-caption gerovault-spend__hint">{{ $t('gerovault.spend.validity') }}</p>
            <GNote v-if="buildError" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="build-error">{{ buildError }}</GNote>
            <GButton tier="primary" type="submit" :loading="building" :disabled="!utxos" data-test="build-button">
              {{ $t('gerovault.spend.build') }}
            </GButton>
          </form>
        </section>

        <!-- The proposal so far: what leaves, what it is worth, what stays. Nothing leaves before the threshold signs. -->
        <aside class="glass-panel gerovault-spend__panel gerovault-spend__summary" :aria-label="$t('gerovault.send.summary.title')" data-test="spend-summary">
          <h2 class="t-label">{{ $t('gerovault.send.summary.title') }}</h2>
          <div class="gerovault-spend__summary-row">
            <span class="t-body-sm gerovault-spend__muted">{{ $t('gerovault.send.summary.leaves') }}</span>
            <VaultAssetLines v-if="summary.leaves.lovelace > 0n || summary.leaves.tokens.length > 0 || summary.minAdaPending" :value="summary.leaves" compact :ada-note="summary.minAdaPending ? $t('gerovault.send.summary.plusMin') : ''" />
            <span v-else class="t-body-sm gerovault-spend__muted" data-test="spend-summary-empty">{{ $t('gerovault.send.summary.empty') }}</span>
          </div>
          <div v-if="summary.worthUsd !== null && (summary.leaves.lovelace > 0n || summary.leaves.tokens.length > 0)" class="gerovault-spend__summary-row gerovault-spend__summary-row--inline">
            <span class="t-body-sm gerovault-spend__muted">{{ $t('gerovault.send.summary.worth') }}</span>
            <span class="t-body-sm g-num gerovault-spend__strong" data-test="spend-summary-worth">{{ moneyText(summary.worthUsd, fiat) }}</span>
          </div>
          <div class="gerovault-spend__summary-row gerovault-spend__summary-row--inline">
            <span class="t-body-sm gerovault-spend__muted">{{ $t('gerovault.send.summary.fee') }}</span>
            <span class="t-body-sm g-num gerovault-spend__strong" data-test="spend-summary-fee">
              {{ trial.status === 'ok' ? $t('gerovault.spend.ada', { amount: adaText(trial.fee) }) : $t('gerovault.send.summary.feeLater') }}
            </span>
          </div>
          <!-- How much of one transaction the proposal uses, measured on a trial build as it will be
               submitted: every owner's witness and the change included. -->
          <div class="gerovault-spend__summary-row" data-test="spend-size">
            <div class="gerovault-spend__summary-row--inline gerovault-spend__size-head">
              <span class="t-body-sm gerovault-spend__muted">{{ $t('gerovault.send.size.title') }}</span>
              <span class="t-caption g-num" :class="sizeWarn || trial.status === 'too_big' ? 'gerovault-spend__busy' : 'gerovault-spend__muted'" data-test="spend-size-text">{{ sizeText }}</span>
            </div>
            <div class="gerovault-spend__meter" role="img" :aria-label="sizeText">
              <i :style="{ width: `${sizePercent}%` }" :class="{ 'gerovault-spend__meter--warn': sizeWarn || trial.status === 'too_big' }"></i>
            </div>
            <GNote v-if="trial.status === 'too_big'" role="status" data-test="spend-size-too-big">{{ $t('gerovault.send.size.tooBig') }}</GNote>
            <span v-else-if="sizeWarn" class="t-caption gerovault-spend__busy" data-test="spend-size-close">{{ $t('gerovault.send.size.close') }}</span>
          </div>
          <div class="gerovault-spend__summary-row gerovault-spend__summary-row--inline">
            <span class="t-body-sm gerovault-spend__muted">{{ $t('gerovault.send.summary.stays') }}</span>
            <span class="t-body-sm g-num gerovault-spend__strong" data-test="spend-summary-stays">{{ $t('gerovault.spend.ada', { amount: adaText(summary.staysLovelace) }) }}</span>
          </div>
          <GNote icon="mdi-information-outline">{{ summaryNote }}</GNote>
        </aside>

        <VaultAssetPicker
          v-if="pickerRecipient"
          :is-open="!!pickerRecipient"
          :title="$t('gerovault.send.pickerTitle', { n: recipients.indexOf(pickerRecipient) + 1 })"
          :token-rows="pickerTokens"
          :collections="holdings?.nfts ?? []"
          :added="pickerAdded"
          :elsewhere="pickerElsewhere"
          :busy="busyAssets"
          :fiat="fiat"
          @close="pickerFor = null"
          @add="addAssets(pickerRecipient, $event)"
        />
      </div>

      <!-- 2 to 4. The approval sheet, this wallet's signature, and the file for the other owners. -->
      <!-- One readable column: a label and its amount never sit a page width apart. -->
      <div v-else-if="session && review && progress" class="gerovault-spend__review" data-test="spend-review">
        <!-- A revoke built from a proposal's dialog: what it ends, said before the sheet that shows only the fee leaving. -->
        <GNote v-if="revokeName" icon="mdi-link-variant-off" role="status" data-test="revoke-note">
          {{ $t('gerovault.spend.revoke.note', { name: revokeName }) }}
        </GNote>
        <SpendApprovalSheet
          :address-book="addressBook"
          :review="review"
          :network="ready.context.network"
          :payment-script-hash="ready.context.paymentScriptHash"
          :own-collateral-address-hex="ownCollateralAddressHex"
          :collateral-provider="collateralProvider"
          :details="detailsVisible"
          :hints="ownHints"
          @handles-blocked="handlesBlocked = $event"
        />
        <SpendSignersCard :progress="progress" :details="detailsVisible" :self-label="selfLabel" />

        <section class="glass-panel gerovault-spend__panel">
          <VaultSignPanel
            :support="support"
            :vault-id="vaultId"
            :body-cbor="session?.bundle.bodyCbor"
            :signed="ownSigned"
            :disabled="review.status !== 'ready' || handlesBlocked"
            :busy="signing"
            :error="signError"
            :password-too="passwordToo"
            @sign="sign"
          />
          <div class="gerovault-spend__actions">
            <GButton tier="tertiary" :disabled="signing" data-test="discard" @click="discard()">{{ $t('gerovault.spend.discard') }}</GButton>
          </div>
        </section>

        <section v-if="ownSigned" class="glass-panel gerovault-spend__panel" data-test="share">
          <h2 class="t-heading gerovault-spend__section-title">{{ $t('gerovault.spend.share.title') }}</h2>
          <!-- A vault with a room sends the proposal to every owner's device; the file stays as the second way. -->
          <template v-if="roomAvailable">
            <p class="t-body gerovault-spend__hint">{{ $t('gerovault.proposals.send.text') }}</p>
            <v-text-field
              v-model="memo"
              :label="$t('gerovault.proposals.send.memoLabel')"
              :hint="$t('gerovault.proposals.send.memoHint')"
              persistent-hint
              :maxlength="MAX_MEMO_CHARS"
              counter
              variant="outlined"
              density="compact"
              autocomplete="off"
              :disabled="proposing"
              data-test="proposal-memo-input"
            />
            <!-- A reference (GV-114): an invoice or order number, shown to the co-owners as the proposer's text. -->
            <v-text-field
              v-model="reference"
              :label="$t('gerovault.proposals.send.referenceLabel')"
              :hint="$t('gerovault.proposals.send.referenceHint')"
              persistent-hint
              :maxlength="MAX_REFERENCE_CHARS"
              :error-messages="referenceError"
              variant="outlined"
              density="compact"
              autocomplete="off"
              :disabled="proposing"
              data-test="proposal-reference-input"
            />
            <GNote v-if="proposeError" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="propose-error">{{ proposeError }}</GNote>
          </template>
          <p v-else class="t-body gerovault-spend__hint">{{ $t('gerovault.spend.share.text') }}</p>
          <div class="gerovault-spend__actions">
            <GButton :tier="roomAvailable ? 'tertiary' : 'secondary'" :disabled="proposing" data-test="save-bundle" @click="saveBundle()">
              <v-icon size="small" start aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.spend.share.saveBundle') }}
            </GButton>
            <GButton :tier="roomAvailable ? 'secondary' : 'primary'" :disabled="proposing" :to="{ name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, params: { vaultId } }" data-test="collect">
              {{ $t('gerovault.spend.share.collect') }}
            </GButton>
            <GButton v-if="roomAvailable" tier="primary" :loading="proposing" :disabled="!!referenceError" data-test="send-to-cosigners" @click="sendToCosigners()">
              <v-icon size="small" start aria-hidden="true">mdi-send-outline</v-icon>{{ $t('gerovault.proposals.send.action') }}
            </GButton>
          </div>
        </section>
      </div>
    </template>
    <LedgerPromptSheet v-if="support === 'ledger'" />
    <KeystonePromptSheet v-if="support === 'keystone'" />
    <TrezorPromptSheet v-if="support === 'trezor'" />
  </div>
</template>

<script setup lang="ts">
import PublicMessageField from '@/shared/components/PublicMessageField.vue';
import { computed, onActivated, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { useVaultAddressBook } from '@/modules/gerovault/addressBook/useVaultAddressBook';
import { useRouteVaultId } from '@/modules/gerovault/detail/useRouteVaultId';
import { useRoute, useRouter } from 'vue-router';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { addOrUpdateContact } from '@/db/wallet-db';
import { walletStore } from '@/stores/walletStore';
import VaultRecipientField from '@/modules/gerovault/spend/recipient/VaultRecipientField.vue';
import { checkRecipient, type ContactRecord, type RecipientContext, type RecipientValue } from '@/modules/gerovault/spend/recipient/recipientModel';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { MAX_MEMO_CHARS, MAX_REFERENCE_CHARS } from '@/shared/gerovault/proposals/constants';
import { isReference } from '@/shared/gerovault/proposals/payloads';
import { HINT_HANDLE, type RecipientHint } from '@/shared/gerovault/proposals/payloads';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient, type ProposalView } from '@/modules/gerovault/proposals/proposalClient';
import { movesNothing, proposalLabel, sharingInputs } from '@/modules/gerovault/proposals/revokeModel';
import { proposalErrorText, summarySlot } from '@/modules/gerovault/proposals/proposalModel';
import { InputSelectionFailure } from '@cardano-sdk/input-selection';
import { SPEND_SIZE_WARN_SHARE, buildVaultSpend, parseAdaAmount, readRecipientAddress, spendSizeShare, utxoTotal, vaultUtxos, type SpendRecipient } from '@/modules/gerovault/spend/buildSpend';
import { baseUnitsToDecimalString, decimalToBaseUnits, exceedsDecimals } from '@/shared/utils/amount';
import { summarizeVaultUtxos } from '@/modules/gerovault/detail/balance';
import { useVaultHoldings } from '@/modules/gerovault/assets/useVaultHoldings';
import { isVaultNft } from '@/modules/gerovault/assets/vaultHoldings';
import { assetsInOpenProposals } from '@/modules/gerovault/assets/openProposalAssets';
import { useVaultProposals } from '@/modules/gerovault/proposals/useVaultProposals';
import { exactQuantityText, moneyText, type FiatFormat } from '@/modules/gerovault/assets/assetDisplay';
import VaultAssetIcon from '@/modules/gerovault/assets/VaultAssetIcon.vue';
import VaultAssetLines from '@/modules/gerovault/assets/VaultAssetLines.vue';
import VaultAssetPicker from '@/modules/gerovault/assets/VaultAssetPicker.vue';
import VaultNftImage from '@/modules/gerovault/assets/VaultNftImage.vue';
import { bundleFileName, createUnsignedBundle, parseUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { isUntouchedForm, rebuildRecipients, type RebuildRecipient } from '@/modules/gerovault/proposals/proposalDisplay';
import { bundleExpirySlot } from '@/services/vaultProposals/proposalChecks';
import { adaText, participantName, errorText, needsPasswordToo, ownLabelOf, tokenName, unavailableKey } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { saveTextFile } from '@/modules/gerovault/spend/files';
import { reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { witnessPlanOf, PLAIN_SPEND_PLAN } from '@/modules/gerovault/dust/operations';
import { deviceSheetOptions } from '@/modules/gerovault/dust/sheetOptions';
import { accountFirstAddress, signerSupport } from '@/modules/gerovault/spend/signer';
import { assertOwnLedgerCanSign } from '@/modules/gerovault/ledger/proposerCheck';
import { requestVaultWitnessFile } from '@/modules/gerovault/spend/signClient';
import { clearSpendSession, spendSession, spendSessionKey, startSpendSession, updateSpendSession } from '@/modules/gerovault/spend/spendSession';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { depositBlockMessage } from '@/modules/gerovault/detail/useDepositGuard';
import { useVaultSpendCap } from '@/modules/gerovault/release/vaultSpendCap';
import { addSignature, createWitnessFile, signingProgress, verifyWitnessFile, witnessesOf } from '@/modules/gerovault/spend/witnesses';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import SpendSignersCard from '@/modules/gerovault/spend/components/SpendSignersCard.vue';
import LedgerPromptSheet from '@/modules/gerovault/ledger/LedgerPromptSheet.vue';
import KeystonePromptSheet from '@/modules/gerovault/keystone/KeystonePromptSheet.vue';
import TrezorPromptSheet from '@/modules/gerovault/trezor/TrezorPromptSheet.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import VaultValue from '@/modules/gerovault/spend/components/VaultValue.vue';
import { trackUsage } from '@/services/usageCounters/trackUsage';

defineOptions({ name: 'GerovaultSpend' });
// A route page in the router's <keep-alive>: every visit is an activation, the first one included.
onActivated(() => trackUsage({ type: 'feature_open', subject: 'vault_sign' }));

/**
 * One token or NFT line. `quantity` is typed in display units with `decimals` (fixed when the line
 * was added, from the signed asset row), or in base units when `base` (no row, or a rebuilt proposal).
 */
interface TokenDraft { id: number; unit: string; quantity: string; decimals: number; base: boolean }
/** `address` is the picked recipient's address, '' until one is picked (GV-99). */
interface RecipientDraft { id: number; recipient: RecipientValue; address: string; ada: string; tokens: TokenDraft[] }

const route = useRoute();
const router = useRouter();
const proposals = useProposalClient();
const { t } = useTranslation();
// Keeps its last value once the user leaves this kept-alive page (useRouteVaultId).
const vaultId = useRouteVaultId();
const { load, wallet, walletId, currentSlot, protocolParameters } = useVaultSpend(vaultId);
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.spend');

const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
/** The vault's shared address book (GV-33): names on the sheet, and a warning for a new destination. */
const addressBook = useVaultAddressBook(walletId, computed(() => ready.value?.context ?? null));
const support = computed(() => signerSupport(wallet.value));
const describe = (error: unknown) => errorText(error, t);

// 1. Propose
let nextId = 1;
const newRecipient = (): RecipientDraft => ({ id: nextId++, recipient: { entry: '', choice: null }, address: '', ada: '', tokens: [] });
const recipients = reactive<RecipientDraft[]>([newRecipient()]);
const publicMessage = ref('');
const fieldErrors = ref<Record<string, string>>({});
const buildError = ref<string | null>(null);
// The release cap (GV-37) of any other vault of this wallet the send pays.
const spendCap = useVaultSpendCap();
const building = ref(false);
const utxos = ref<Cardano.Utxo[] | null>(null);
const utxoError = ref(false);

const balance = computed(() => {
  const total = utxoTotal(utxos.value ?? []);
  return {
    lovelace: total.lovelace,
    tokens: [...total.assets].map(([id, quantity]) => ({ policyId: id.slice(0, 56), assetNameHex: id.slice(56), quantity })),
  };
});

// What the vault holds, valued as its Assets tab values it (GV-96): names, decimals from the signed
// asset row, NFT pictures, market prices for the summary.
const spendBalance = computed(() => (utxos.value ? summarizeVaultUtxos(utxos.value) : undefined));
const { holdings, meta, convertFiat, currencySymbol } = useVaultHoldings(spendBalance);
const fiat: FiatFormat = { convert: usd => convertFiat(usd), get symbol() { return currencySymbol(); } };
/** Tokens and NFTs the vault can send (ADA has its own field). */
const assetCount = computed(() => (holdings.value?.tokens.filter(row => !row.isNative).length ?? 0) + (holdings.value?.nftCount ?? 0));

interface AssetInfo { name: string; ticker: string; image?: string; nft: boolean; held: bigint }
const heldByUnit = computed(() => new Map((spendBalance.value?.assets ?? []).map(asset => [asset.assetId, asset.quantity])));
function assetOf(unit: string): AssetInfo {
  const info = meta.value.get(unit);
  const held = heldByUnit.value.get(unit) ?? 0n;
  const row = holdings.value?.tokens.find(r => r.unit === unit);
  return {
    name: displayLabel(info?.name ?? (tokenName({ assetNameHex: unit.slice(56) }) || unit.slice(0, 16))),
    ticker: info?.ticker ? displayLabel(info.ticker) : '',
    ...(info?.image || row?.img ? { image: info?.image || row?.img } : {}),
    nft: isVaultNft(held, info),
    held,
  };
}
const decimalsOf = (token: TokenDraft) => (token.base ? 0 : token.decimals);
const heldText = (token: TokenDraft) => exactQuantityText(assetOf(token.unit).held, decimalsOf(token));

// Assets another open proposal already spends a coin of (GV-100): allowed, and said, since whichever
// proposal is submitted first spends the coin and the other goes stale.
const openProposals = useVaultProposals({
  walletId: computed(() => walletId.value ?? undefined),
  record: computed(() => ready.value?.record),
  utxos: computed(() => utxos.value ?? []),
  utxosKnown: computed(() => utxos.value !== null),
  timers: false,
});
const busyAssets = computed(() => assetsInOpenProposals(openProposals.rows.value, utxos.value ?? []));

// Recipients (GV-99): contacts, the owner's other vaults, $handles and pasted addresses.
const contacts = computed(() => (walletStore.contacts ?? {}) as Readonly<Record<string, ContactRecord>>);
const recipientContext = computed<RecipientContext>(() => ({
  networkId: ready.value?.context.networkId ?? 0,
  paymentScriptHash: ready.value?.context.paymentScriptHash ?? '',
  knownVaults: ready.value?.knownVaults ?? [],
}));
const otherVaults = computed(() => (ready.value?.knownVaults ?? []).flatMap(vault => {
  try {
    const address = Cardano.Address.fromBytes(HexBlob(vault.baseAddressHex)).toBech32();
    return [{ vaultId: vault.vaultId, name: vault.name !== undefined ? displayLabel(vault.name) : t('gerovault.recipient.yourVault'), address }];
  } catch {
    return [];
  }
}));

function setRecipient(draft: RecipientDraft, value: RecipientValue): void {
  draft.recipient = value;
  draft.address = value.choice?.address ?? '';
  delete fieldErrors.value[`${draft.id}.address`];
}

/** A rebuilt proposal's address, picked again as a pasted address (it was checked when first proposed). */
function rebuiltRecipient(address: string): RecipientValue {
  const context = recipientContext.value;
  try {
    return { entry: address, choice: checkRecipient(address, context, { kind: 'address' }) };
  } catch {
    return { entry: address, choice: null };
  }
}

/** Saved for this wallet, as the wallet's own Send saves a contact. */
async function saveContact(contact: ContactRecord): Promise<void> {
  const walletRecord = walletStore.loggedWallet as { id?: number } | null;
  if (typeof walletRecord?.id !== 'number') return;
  walletStore.contacts = { ...(walletStore.contacts ?? {}), [contact.address]: contact };
  await addOrUpdateContact(walletRecord.id, contact);
}

function addRecipient(): void {
  recipients.push(newRecipient());
}
function removeRecipient(id: number): void {
  const index = recipients.findIndex(r => r.id === id);
  if (index >= 0 && recipients.length > 1) recipients.splice(index, 1);
}
function removeToken(recipient: RecipientDraft, id: number): void {
  recipient.tokens = recipient.tokens.filter(token => token.id !== id);
}

// Assets (GV-100): the picker adds lines; an NFT is one, a token's amount is typed in display units.
const pickerFor = ref<number | null>(null);
const pickerRecipient = computed(() => recipients.find(r => r.id === pickerFor.value) ?? null);
const pickerTokens = computed(() => (holdings.value?.tokens ?? []).filter(row => !row.isNative));
const pickerAdded = computed(() => new Set(pickerRecipient.value?.tokens.map(token => token.unit) ?? []));
/** NFTs already on another payment of this proposal, with that payment's number. */
const pickerElsewhere = computed(() => {
  const out = new Map<string, number>();
  recipients.forEach((draft, i) => {
    if (draft.id === pickerFor.value) return;
    for (const token of draft.tokens) if (assetOf(token.unit).nft) out.set(token.unit, i + 1);
  });
  return out;
});

/**
 * The decimals a line is typed in are fixed when it is added, from the signed asset row; a unit
 * whose row has not answered is typed in base units and says so. What the owner saw is what is sent.
 */
function addAssets(recipient: RecipientDraft, units: readonly string[]): void {
  for (const unit of units) {
    if (recipient.tokens.some(token => token.unit === unit)) continue;
    const decimals = meta.value.get(unit)?.decimals;
    const nft = assetOf(unit).nft;
    recipient.tokens.push({ id: nextId++, unit, quantity: nft ? '1' : '', decimals: decimals ?? 0, base: !nft && decimals === undefined });
  }
  pickerFor.value = null;
}

/** Base units a line asks for, or null when its amount does not read. */
function lineUnits(token: TokenDraft): bigint | null {
  if (assetOf(token.unit).nft) return 1n;
  const text = token.quantity.trim().replace(/,/g, '');
  if (!/^[0-9]+(\.[0-9]+)?$/.test(text) || exceedsDecimals(text, decimalsOf(token))) return null;
  const units = decimalToBaseUnits(text, decimalsOf(token));
  return units > 0n ? units : null;
}

/** Max: what the vault holds of the asset, less what the other lines of this proposal already send. */
function fillMax(recipient: RecipientDraft, token: TokenDraft): void {
  let others = 0n;
  for (const draft of recipients) {
    for (const line of draft.tokens) if (line !== token && line.unit === token.unit) others += lineUnits(line) ?? 0n;
  }
  const remaining = assetOf(token.unit).held - others;
  token.quantity = remaining > 0n ? baseUnitsToDecimalString(remaining, decimalsOf(token)) : '0';
  delete fieldErrors.value[`${recipient.id}.${token.id}`];
}

/** The proposal so far, from the form as typed: nothing here is built or proven. */
const summary = computed(() => {
  let lovelace = 0n;
  let minAdaPending = false;
  const tokens = new Map<string, bigint>();
  for (const draft of recipients) {
    if (draft.ada.trim() === '' && draft.tokens.length > 0) minAdaPending = true;
    else {
      try {
        lovelace += parseAdaAmount(draft.ada);
      } catch {
        // Not readable yet: the field shows why when the form is sent.
      }
    }
    for (const token of draft.tokens) {
      const units = lineUnits(token);
      if (units !== null) tokens.set(token.unit, (tokens.get(token.unit) ?? 0n) + units);
    }
  }
  const leaves = {
    lovelace,
    tokens: [...tokens].map(([unit, quantity]) => ({ policyId: unit.slice(0, 56), assetNameHex: unit.slice(56), quantity })),
  };
  const rows = holdings.value?.tokens ?? [];
  const ada = rows.find(row => row.isNative);
  let worthUsd: number | null = ada?.price ? (Number(lovelace) / 1e6) * ada.price : null;
  for (const [unit, quantity] of tokens) {
    const row = rows.find(r => r.unit === unit);
    if (row?.price && worthUsd !== null) worthUsd += (Number(quantity) / Math.pow(10, row.decimals)) * row.price;
  }
  const held = spendBalance.value?.lovelace ?? 0n;
  return { leaves, minAdaPending, worthUsd, staysLovelace: held > lovelace ? held - lovelace : 0n };
});
const summaryNote = computed(() => {
  const context = ready.value?.context;
  return context ? t('gerovault.send.summary.nothingLeaves', { threshold: context.threshold, owners: context.owners.length }) : '';
});

/**
 * The vault's coins. `quiet` keeps what is shown until the new read answers, and keeps it if that
 * read fails: the page is kept alive, and coming back to it must not blank the form's balance.
 */
async function loadUtxos(quiet = false): Promise<void> {
  const current = ready.value;
  if (!current) return;
  if (!quiet) {
    utxoError.value = false;
    utxos.value = null;
  }
  try {
    const read = vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context);
    if (ready.value === current) {
      utxos.value = read;
      utxoError.value = false;
    }
  } catch {
    if (!quiet) utxoError.value = true;
  }
}

// The route is kept alive: coming back to the form reads the vault's coins again, so a deposit made
// meanwhile (tokens and NFTs included) is there to send. Not while a proposal is under review.
let firstActivation = true;
onActivated(() => {
  if (firstActivation) {
    firstActivation = false;
    return;
  }
  if (phase.value === 'form' && !building.value) void loadUtxos(true);
});

/**
 * The trial build behind the size meter (GV-100): the form as it stands, built as Review would build
 * it, a moment after the last change. Nothing is kept from it: Review builds again.
 */
type Trial = { readonly status: 'idle' } | { readonly status: 'ok'; readonly share: number; readonly fee: bigint } | { readonly status: 'too_big' };
const trial = shallowRef<Trial>({ status: 'idle' });
const TRIAL_DELAY_MS = 700;
let trialTimer: ReturnType<typeof setTimeout> | undefined;
let trialRun = 0;
const sizePercent = computed(() => (trial.value.status === 'ok' ? Math.min(100, Math.round(trial.value.share * 100)) : trial.value.status === 'too_big' ? 100 : 0));
const sizeWarn = computed(() => trial.value.status === 'ok' && trial.value.share >= SPEND_SIZE_WARN_SHARE);
const sizeText = computed(() => (trial.value.status === 'ok'
  ? t('gerovault.send.size.share', { percent: sizePercent.value })
  : trial.value.status === 'too_big' ? t('gerovault.send.size.over') : '—'));

async function measure(): Promise<void> {
  const current = ready.value;
  const params = protocolParameters.value;
  const slot = currentSlot.value;
  const read = current && params && slot !== null && utxos.value && phase.value === 'form' ? readForm(false) : null;
  if (!current || !params || slot === null || !utxos.value || !read) {
    trial.value = { status: 'idle' };
    return;
  }
  const mine = ++trialRun;
  try {
    const built = await buildVaultSpend({ context: current.context, utxos: utxos.value, recipients: read, publicMessage: publicMessage.value, protocolParameters: params, currentSlot: slot });
    if (mine === trialRun) trial.value = { status: 'ok', share: spendSizeShare(built, params), fee: built.fee };
  } catch (error) {
    if (mine !== trialRun) return;
    // Coin selection gives up when the inputs it needs no longer fit one transaction; a fee above the
    // native bound is the same limit reached the other way.
    const tooBig = error instanceof VaultSpendError
      && ((error.code === 'INSUFFICIENT_FUNDS' && error.detail === InputSelectionFailure.MaximumInputCountExceeded) || error.code === 'FEE_TOO_HIGH');
    trial.value = tooBig ? { status: 'too_big' } : { status: 'idle' };
  }
}

watch(
  () => [
    recipients.map(r => [r.address, r.ada, r.tokens.map(token => [token.unit, token.quantity, token.decimals, token.base])]),
    publicMessage.value,
    utxos.value,
    protocolParameters.value,
    currentSlot.value,
  ],
  () => {
    if (trialTimer) clearTimeout(trialTimer);
    trialTimer = setTimeout(() => { void measure(); }, TRIAL_DELAY_MS);
  },
  { deep: true },
);
onBeforeUnmount(() => { if (trialTimer) clearTimeout(trialTimer); });

/** The typed form as recipients, with an error under each field that does not read; `show` false reads silently. */
function readForm(show = true): SpendRecipient[] | null {
  const context = ready.value?.context;
  if (!context) return null;
  const errors: Record<string, string> = {};
  const read: SpendRecipient[] = [];
  /** Base units of each unit across every payment, against what the vault holds. */
  const asked = new Map<string, { units: bigint; lines: string[] }>();
  for (const draft of recipients) {
    let address = '';
    let lovelace = 0n;
    const assets = new Map<Cardano.AssetId, bigint>();
    if (!draft.recipient.choice) {
      errors[`${draft.id}.address`] = t(draft.recipient.entry.trim() === '' ? 'gerovault.recipient.error.missing' : 'gerovault.recipient.error.notPicked');
    } else {
      try {
        address = readRecipientAddress(draft.recipient.choice.address, context);
      } catch (error) {
        errors[`${draft.id}.address`] = describe(error);
      }
    }
    try {
      lovelace = draft.ada.trim() === '' && draft.tokens.length > 0 ? 0n : parseAdaAmount(draft.ada);
    } catch (error) {
      errors[`${draft.id}.ada`] = describe(error);
    }
    for (const token of draft.tokens) {
      const key = `${draft.id}.${token.id}`;
      const units = lineUnits(token);
      if (units === null) {
        errors[key] = exceedsDecimals(token.quantity.trim().replace(/,/g, ''), decimalsOf(token))
          ? t('gerovault.send.error.decimals', { decimals: decimalsOf(token) })
          : t('gerovault.send.error.amount');
        continue;
      }
      const unit = token.unit as Cardano.AssetId;
      assets.set(unit, (assets.get(unit) ?? 0n) + units);
      const total = asked.get(token.unit) ?? { units: 0n, lines: [] };
      asked.set(token.unit, { units: total.units + units, lines: [...total.lines, key] });
    }
    read.push({ address, lovelace, assets });
  }
  for (const [unit, { units, lines }] of asked) {
    const info = assetOf(unit);
    if (units <= info.held) continue;
    const token = recipients.flatMap(r => r.tokens).find(line => line.unit === unit);
    const message = t('gerovault.send.error.moreThanHeld', { amount: exactQuantityText(info.held, token ? decimalsOf(token) : 0), name: info.ticker || info.name });
    for (const key of lines) errors[key] = message;
  }
  if (show) fieldErrors.value = errors;
  return Object.keys(errors).length === 0 ? read : null;
}
// 2 to 4. Review, sign, share
const sessionKey = computed(() => (ready.value && walletId.value !== null ? spendSessionKey(walletId.value, ready.value.context.vaultId) : null));
const session = computed(() => (sessionKey.value ? spendSession(sessionKey.value) ?? null : null));
const review = ref<SpendReview | null>(null);
/**
 * The handles this proposer typed, by the output they paid (GV-102). They go with the proposal so
 * every co-owner's device looks each one up again; contact names never go.
 */
const ownHints = computed<RecipientHint[]>(() => {
  const current = review.value;
  if (!current || current.status !== 'ready') return [];
  const handles = new Map<string, string>();
  for (const draft of recipients) {
    const source = draft.recipient.choice?.source;
    if (source?.kind === 'handle') handles.set(draft.recipient.choice!.address, source.handle);
  }
  return current.outputs
    .filter(output => output.kind === 'external' && handles.has(output.address))
    .map(output => ({ output: output.index, handle: handles.get(output.address)! }))
    .filter(hint => HINT_HANDLE.test(hint.handle))
    .sort((a, b) => a.output - b.output);
});
/** What the witness set needs beyond payment signatures: read from this device's own sheet. */
const plan = computed(() => (ready.value && review.value?.status === 'ready' ? witnessPlanOf(review.value.operation, ready.value.context) : PLAIN_SPEND_PLAN));
/** The owner whose signature file carried the collateral witness: the proposer, by their label. */
const collateralProvider = computed(() => {
  const current = ready.value;
  const provider = session.value?.collection.signatures.find(s => s.collateralWitness);
  if (!current || !provider) return null;
  const index = current.context.owners.indexOf(provider.signer.credential);
  return participantName(provider.signer, t('gerovault.spend.signers.owner', { n: index + 1 }));
});
/** This wallet's first address, raw hex, so the sheet can say a DUST operation's collateral is its own. */
const ownCollateralAddressHex = ref<string | null>(null);
watch([() => wallet.value?.publicKey, () => ready.value?.context.network], ([key, network]) => {
  if (!network) return;
  void accountFirstAddress(key, network).then(address => { ownCollateralAddressHex.value = address?.hex ?? null; });
}, { immediate: true });
const phase = computed<'form' | 'review'>(() => (session.value && review.value ? 'review' : 'form'));
const progress = computed(() => (session.value && ready.value ? signingProgress(session.value.collection, ready.value.context, plan.value) : null));
const ownSigned = computed(() => !!progress.value?.owners.some(o => o.participant.self && o.signed));
const signing = ref(false);
/** A handle on the sheet points elsewhere now and the owner has not said they checked the address (GV-102). */
const handlesBlocked = ref(false);
const signError = ref<string | null>(null);
/** A PassKey wallet that also set a spending password: the background said so, and the panel then asks for it. */
const passwordToo = ref(false);
const selfLabel = computed(() => ownLabelOf(ready.value?.record));

async function refreshReview(): Promise<void> {
  const current = ready.value;
  const active = session.value;
  if (!current || !active) {
    review.value = null;
    return;
  }
  const next = await reviewBundle(active.bundle, current.context, {
    currentSlot: currentSlot.value,
    knownVaults: current.knownVaults,
    ...(await deviceSheetOptions({ network: current.context.network, walletId: walletId.value, accountPublicKey: wallet.value?.publicKey, txId: active.bundle.txId, bodyCbor: active.bundle.bodyCbor })),
  });
  // Kept only while the session still holds the transaction it describes.
  if (session.value?.bundle.txId === active.bundle.txId) review.value = next;
}

// The session can change while this kept-alive page is away (the proposal dialog puts a revoke in it):
// the sheet is computed again for the new transaction, and nothing older is shown meanwhile.
watch(() => session.value?.bundle.txId, (next, previous) => {
  if (next === previous) return;
  if (review.value && review.value.txId !== next) review.value = null;
  void refreshReview();
});

async function build(): Promise<void> {
  const key = sessionKey.value;
  const current = ready.value;
  if (!key || !current || building.value || !utxos.value) return;
  buildError.value = null;
  const read = readForm();
  if (!read) return;
  building.value = true;
  try {
    if (!protocolParameters.value || currentSlot.value === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
    const built = await buildVaultSpend({
      context: current.context,
      utxos: utxos.value,
      recipients: read,
      publicMessage: publicMessage.value,
      protocolParameters: protocolParameters.value,
      currentSlot: currentSlot.value,
    });
    const bundle = await createUnsignedBundle(current.context, built, current.reader.txCbor);
    await assertOwnLedgerCanSign(wallet.value, current.context, [bundle]);
    // Held to the cap before the review opens: a send that would take another vault of this wallet
    // past its release cap is not proposed.
    const capped = await spendCap.check(current.record, [await reviewBundle(bundle, current.context, { currentSlot: currentSlot.value, knownVaults: current.knownVaults })]);
    if (capped) {
      buildError.value = depositBlockMessage(capped, t);
      return;
    }
    startSpendSession(key, bundle);
    await refreshReview();
  } catch (error) {
    buildError.value = describe(error);
  } finally {
    building.value = false;
  }
}

/** `rootKeyBytes`: a PassKey wallet's root key, opened by its PassKey in this page. Wiped here whatever happens. */
async function sign(password: string, rootKeyBytes?: Uint8Array): Promise<void> {
  const keyBytes = rootKeyBytes ? Array.from(rootKeyBytes) : undefined;
  rootKeyBytes?.fill(0);
  try {
    const key = sessionKey.value;
    const current = ready.value;
    const active = session.value;
    // Signs only the transaction the sheet on screen describes, and not while a changed handle waits (GV-102).
    if (!key || !current || !active || signing.value || handlesBlocked.value || review.value?.status !== 'ready' || review.value.txId !== active.bundle.txId) return;
    signing.value = true;
    signError.value = null;
    try {
      if (walletId.value === null) throw new VaultSpendError('UNSUPPORTED_WALLET', 'No wallet');
      // Signed in the background worker; only the witness file comes back.
      const file = await requestVaultWitnessFile({
        walletId: walletId.value,
        vaultId: current.context.vaultId,
        bundle: active.bundle,
        ...(password ? { password } : {}),
        ...(keyBytes ? { privateKeyBytes: keyBytes } : {}),
      });
      const verified = await verifyWitnessFile(file, active.bundle, current.context, plan.value);
      updateSpendSession(key, { collection: addSignature(active.collection, verified).collection });
    } catch (error) {
      passwordToo.value = passwordToo.value || needsPasswordToo(error);
      signError.value = needsPasswordToo(error) ? t('gerovault.spend.sign.passkeyPasswordToo') : describe(error);
    } finally {
      signing.value = false;
    }
  } finally {
    keyBytes?.fill(0);
  }
}

function saveBundle(): void {
  const active = session.value;
  if (active) saveTextFile(bundleFileName(active.bundle), signingFileText(active.bundle));
}

// The vault's room on gero-sync, when every owner has a linked device: the proposal goes to their devices.
const roomAvailable = ref(false);
const memo = ref('');
/** The request's reference (GV-114), sent only when it reads as one. */
const reference = ref('');
const referenceError = computed(() => (reference.value.trim() === '' || isReference(reference.value.trim()) ? '' : t('gerovault.proposals.send.referenceInvalid')));
const proposing = ref(false);
const proposeError = ref<string | null>(null);

async function checkRoom(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  roomAvailable.value = false;
  if (!current || id === null) return;
  try {
    // Asked of gero-sync itself, not only of what this device holds: with the room routes switched
    // off (or out of reach) a proposal could not be sent, and the signing file is the way.
    const { room } = await proposals.sync(id, current.context.vaultId);
    roomAvailable.value = room.available && room.syncError !== 'not_found' && room.syncError !== 'network';
  } catch {
    // No room known: the signing file is the way.
  }
}

// Rebuild (`?rebuild=<proposalId>`): a stale or expired proposal's payments and note fill the form, to build a
// fresh one. Nothing is signed or sent by this: the old proposal stays closed, the new one gets its own id.
const rebuilt = ref(false);
/** The proposal the form was filled from: named when the new one is sent, so the old row stops offering Rebuild. */
const rebuiltFrom = ref<string | null>(null);
/** What an earlier proposal would fill in, held back because the form was already typed into. */
const rebuildOffer = shallowRef<{ from: string; drafts: RebuildRecipient[]; memo: string; reference: string; publicMessage: string } | null>(null);

function fillFromProposal(from: string, drafts: readonly RebuildRecipient[], note: string, ref: string, message: string): void {
  recipients.splice(0, recipients.length, ...drafts.map(draft => ({
    id: nextId++,
    recipient: rebuiltRecipient(draft.address),
    address: draft.address,
    ada: draft.ada,
    // A rebuilt proposal's quantities are base units: kept exact, and the line says so.
    tokens: draft.tokens.map(token => ({ id: nextId++, unit: token.unit, quantity: token.quantity, decimals: 0, base: true })),
  })));
  memo.value = note;
  publicMessage.value = message;
  // The reference goes with the rebuilt request too (review finding).
  reference.value = ref;
  fieldErrors.value = {};
  rebuilt.value = true;
  rebuiltFrom.value = from;
  rebuildOffer.value = null;
}
function useRebuildOffer(): void {
  const offer = rebuildOffer.value;
  if (offer) fillFromProposal(offer.from, offer.drafts, offer.memo, offer.reference, offer.publicMessage);
}
function dismissRebuildOffer(): void {
  rebuildOffer.value = null;
}

async function prefillFromProposal(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  const from = route.query['rebuild'];
  if (!current || id === null || typeof from !== 'string' || !/^[0-9a-f]{32}$/.test(from) || session.value || rebuilt.value || rebuildOffer.value) return;
  try {
    const old = await proposals.get(id, current.context.vaultId, from);
    if (!old.bundleText) return;
    const bundle = parseUnsignedBundle(old.bundleText);
    // Read at the old body's own validity, so an expired proposal still says what it paid.
    const before = await reviewBundle(bundle, current.context, { currentSlot: summarySlot(bundleExpirySlot(bundle), null), knownVaults: current.knownVaults });
    const drafts = rebuildRecipients(before);
    if (!drafts) return;
    // Only a form nobody typed into is filled by itself (the read above takes a moment, and the
    // form is usable meanwhile); otherwise the earlier proposal is offered and the owner decides.
    const message = before.status === 'ready' ? before.summary.publicMessage?.join('\n') ?? '' : '';
    if (isUntouchedForm(recipients.map(r => ({ ...r, address: r.recipient.entry }))) && !publicMessage.value && memo.value.trim() === '') fillFromProposal(from, drafts, old.memo, old.reference ?? '', message);
    else rebuildOffer.value = { from, drafts, memo: old.memo, reference: old.reference ?? '', publicMessage: message };
  } catch {
    // The form stays empty: the proposal is not on this device, or no longer reads.
  }
}

async function sendToCosigners(): Promise<void> {
  const key = sessionKey.value;
  const current = ready.value;
  const active = session.value;
  const id = walletId.value;
  if (!key || !current || !active || id === null || proposing.value) return;
  proposing.value = true;
  proposeError.value = null;
  try {
    // This wallet's signature goes with the proposal, as the witness file a co-owner would import.
    const own = active.collection.signatures.find(s => s.signer.credential === current.context.self.credential);
    const witnessFile = own ? signingFileText(createWitnessFile(active.bundle, own.signer, witnessesOf(own))) : undefined;
    if (referenceError.value) return;
    const proposed = await proposals.propose(id, current.context.vaultId, { bundle: active.bundle, memo: memo.value.trim(), ...(reference.value.trim() ? { reference: reference.value.trim() } : {}), hints: ownHints.value, ...(witnessFile ? { witnessFile } : {}), ...(rebuiltFrom.value ? { rebuiltFrom: rebuiltFrom.value } : {}) });
    clearSpendSession(key);
    memo.value = '';
    publicMessage.value = '';
    reference.value = '';
    await router.push({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: current.context.vaultId, proposalId: proposed.proposalId } });
  } catch (error) {
    proposeError.value = proposalErrorText(error, t);
  } finally {
    proposing.value = false;
  }
}

// Revoke (`?revokes=<proposalId>`): the proposal's dialog built a revoke of it into this session. Said
// only while the session's transaction is one: nothing leaves but the fee, and it spends that proposal's funds.
const revokeTarget = shallowRef<ProposalView | null>(null);
const revokeName = computed(() => {
  const target = revokeTarget.value;
  const active = session.value;
  if (!target || !active || !movesNothing(review.value)) return '';
  return sharingInputs({ proposalId: '', inputs: active.bundle.inputs }, [target]).length > 0 ? proposalLabel(target) : '';
});

async function loadRevokeTarget(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  const from = route.query['revokes'];
  revokeTarget.value = null;
  if (!current || id === null || typeof from !== 'string' || !/^[0-9a-f]{32}$/.test(from)) return;
  try {
    const target = await proposals.get(id, current.context.vaultId, from);
    revokeTarget.value = target;
    // The other owners read the note first: it says what this proposal is for, in the proposer's words.
    if (memo.value.trim() === '') {
      memo.value = t('gerovault.spend.revoke.memo', { name: target.memo || (target.txId ?? target.proposalId).slice(0, 8) }).slice(0, MAX_MEMO_CHARS);
    }
  } catch {
    // Not on this device: the sheet still shows that only the fee leaves.
  }
}

// Staking (`?stake=<action>&pool=<name>`): the Staking tab built the proposal into this session. The
// other owners read the note first, so it says what the proposal does, unless the owner wrote one.
const STAKE_MEMO_KEYS = {
  register_delegate: 'gerovault.staking.memo.registerDelegate',
  delegate: 'gerovault.staking.memo.delegate',
  withdraw: 'gerovault.staking.memo.withdraw',
  deregister: 'gerovault.staking.memo.deregister',
  vote_delegate: 'gerovault.staking.memo.vote',
  register_vote: 'gerovault.staking.memo.vote',
  drep_register: 'gerovault.drep.memo.register',
  drep_update: 'gerovault.drep.memo.update',
  drep_retire: 'gerovault.drep.memo.retire',
  vote: 'gerovault.drep.memo.vote',
} as const;
function prefillStakeMemo(): void {
  const kind = route.query['stake'];
  const pool = route.query['pool'];
  if (typeof kind !== 'string' || !Object.hasOwn(STAKE_MEMO_KEYS, kind) || memo.value.trim() !== '') return;
  const name = typeof pool === 'string' ? pool.slice(0, 60) : '';
  memo.value = t(STAKE_MEMO_KEYS[kind as keyof typeof STAKE_MEMO_KEYS], { pool: name }).slice(0, MAX_MEMO_CHARS);
}

function discard(): void {
  if (sessionKey.value) clearSpendSession(sessionKey.value);
  review.value = null;
  signError.value = null;
}

watch(() => ready.value?.context.vaultId, () => { publicMessage.value = ''; });
watch(ready, current => {
  if (!current) return;
  void loadUtxos();
  void refreshReview();
  void checkRoom();
  void prefillFromProposal();
  void loadRevokeTarget();
  prefillStakeMemo();
}, { immediate: true });
watch(() => route.query['revokes'], () => { void loadRevokeTarget(); });
watch(() => route.query['stake'], () => { prefillStakeMemo(); });
</script>

<style scoped>
.gerovault-spend__offer {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  margin-top: var(--g-s-2);
}
.gerovault-spend {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  max-width: var(--g-content-max);
}
.gerovault-spend__review {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  width: 100%;
  max-width: 760px;
}
.gerovault-spend__header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.gerovault-spend__heading {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  min-width: 0;
}
.gerovault-spend__heading h1,
.gerovault-spend__vault-name,
.gerovault-spend__section-title {
  margin: 0;
}
.gerovault-spend__vault-name {
  overflow-wrap: anywhere;
}
.gerovault-spend__panel {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
}
.gerovault-spend__balance {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.gerovault-spend__hint {
  margin: 0;
}
.gerovault-spend__form {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.gerovault-spend__recipient {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin: 0;
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}
.gerovault-spend__recipient legend {
  padding: 0 var(--g-s-1);
}
.gerovault-spend__compose {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-4);
  align-items: flex-start;
}
.gerovault-spend__main {
  flex: 999 1 520px;
  min-width: 0;
}
.gerovault-spend__summary {
  flex: 1 1 280px;
  min-width: 0;
  gap: var(--g-s-3);
}
.gerovault-spend__summary h2 {
  margin: 0;
}
.gerovault-spend__summary-row {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding-bottom: var(--g-s-2);
  border-bottom: 1px solid var(--g-hairline-1);
}
.gerovault-spend__summary-row--inline {
  flex-direction: row;
  justify-content: space-between;
  align-items: baseline;
}
.gerovault-spend__assets {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.gerovault-spend__asset {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(120px, 200px) auto;
  align-items: center;
  gap: var(--g-s-2);
}
.gerovault-spend__asset-name {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-width: 0;
}
.gerovault-spend__asset-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.gerovault-spend__asset-actions {
  display: inline-flex;
  align-items: center;
}
.gerovault-spend__fixed {
  justify-self: end;
  color: var(--g-text-1);
  padding-right: var(--g-s-3);
}
.gerovault-spend__strong {
  color: var(--g-text-1);
}
.gerovault-spend__busy {
  color: var(--g-warning);
}
.gerovault-spend__size-head {
  display: flex;
}
/* The size meter: a track and a fill, a control-sized solid. */
.gerovault-spend__meter {
  height: 6px;
  border-radius: var(--g-r-pill);
  background: var(--g-hairline-2);
  overflow: hidden;
}
.gerovault-spend__meter i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--g-accent);
  transition: width var(--g-dur-base) var(--g-ease);
}
.gerovault-spend__meter i.gerovault-spend__meter--warn {
  background: var(--g-warning);
}
.gerovault-spend__muted {
  color: var(--g-text-3);
}
.gerovault-spend__ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 600px) {
  /* One column at side-panel width: the summary follows the form, full width. */
  .gerovault-spend__summary {
    flex-basis: 100%;
  }
  .gerovault-spend__asset {
    grid-template-columns: minmax(0, 1fr) auto auto;
  }
  /* A typed amount takes the next row at full width; an NFT's fixed 1 stays beside its name. */
  .gerovault-spend__asset > .v-input {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}
.gerovault-spend__row-actions,
.gerovault-spend__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--g-s-2);
}
.gerovault-spend__add {
  align-self: flex-start;
}
</style>
