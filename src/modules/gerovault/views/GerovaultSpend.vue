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
      <!-- 1. Propose: recipients and amounts. -->
      <section v-if="phase === 'form'" class="glass-panel gerovault-spend__panel" data-test="spend-form">
        <div class="gerovault-spend__balance">
          <span class="t-label">{{ $t('gerovault.spend.balance') }}</span>
          <ErrorState v-if="utxoError" :message="$t('gerovault.spend.error.utxos')" retryable @retry="loadUtxos()" />
          <template v-else-if="utxos">
            <VaultValue :value="balance" :details="detailsVisible" />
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
              :error-messages="fieldErrors[`${recipient.id}.ada`]"
              variant="outlined"
              density="compact"
              inputmode="decimal"
              autocomplete="off"
              hide-details="auto"
              data-test="recipient-ada"
            />
            <div v-for="token in recipient.tokens" :key="token.id" class="gerovault-spend__token">
              <v-select
                v-model="token.unit"
                :items="tokenItems"
                :label="$t('gerovault.spend.token')"
                variant="outlined"
                density="compact"
                hide-details="auto"
                attach
              />
              <v-text-field
                v-model="token.quantity"
                :label="$t('common.quantity')"
                :error-messages="fieldErrors[`${recipient.id}.${token.id}`]"
                variant="outlined"
                density="compact"
                inputmode="numeric"
                hide-details="auto"
              />
              <GButton tier="tertiary" compact :aria-label="$t('common.remove')" @click="removeToken(recipient, token.id)">
                <v-icon size="small" aria-hidden="true">mdi-close</v-icon>
              </GButton>
            </div>
            <div class="gerovault-spend__row-actions">
              <GButton v-if="tokenItems.length > 0" tier="tertiary" compact @click="addToken(recipient)">
                <v-icon size="small" start aria-hidden="true">mdi-plus</v-icon>{{ $t('gerovault.spend.addToken') }}
              </GButton>
              <GButton v-if="recipients.length > 1" tier="tertiary" compact @click="removeRecipient(recipient.id)">
                {{ $t('common.remove') }}
              </GButton>
            </div>
          </fieldset>

          <GButton tier="secondary" compact class="gerovault-spend__add" @click="addRecipient()">
            <v-icon size="small" start aria-hidden="true">mdi-plus</v-icon>{{ $t('gerovault.spend.addRecipient') }}
          </GButton>

          <p class="t-caption gerovault-spend__hint">{{ $t('gerovault.spend.validity') }}</p>
          <GNote v-if="buildError" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="build-error">{{ buildError }}</GNote>
          <GButton tier="primary" type="submit" :loading="building" :disabled="!utxos" data-test="build-button">
            {{ $t('gerovault.spend.build') }}
          </GButton>
        </form>
      </section>

      <!-- 2 to 4. The approval sheet, this wallet's signature, and the file for the other owners. -->
      <template v-else-if="session && review && progress">
        <!-- A revoke built from a proposal's dialog: what it ends, said before the sheet that shows only the fee leaving. -->
        <GNote v-if="revokeName" icon="mdi-link-variant-off" role="status" data-test="revoke-note">
          {{ $t('gerovault.spend.revoke.note', { name: revokeName }) }}
        </GNote>
        <SpendApprovalSheet
          :review="review"
          :network="ready.context.network"
          :payment-script-hash="ready.context.paymentScriptHash"
          :details="detailsVisible"
        />
        <SpendSignersCard :progress="progress" :details="detailsVisible" :self-label="selfLabel" />

        <section class="glass-panel gerovault-spend__panel">
          <VaultSignPanel
            :support="support"
            :signed="ownSigned"
            :disabled="review.status !== 'ready'"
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
            <GButton v-if="roomAvailable" tier="primary" :loading="proposing" data-test="send-to-cosigners" @click="sendToCosigners()">
              <v-icon size="small" start aria-hidden="true">mdi-send-outline</v-icon>{{ $t('gerovault.proposals.send.action') }}
            </GButton>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue';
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
import { MAX_MEMO_CHARS } from '@/shared/gerovault/proposals/constants';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient, type ProposalView } from '@/modules/gerovault/proposals/proposalClient';
import { movesNothing, proposalLabel, sharingInputs } from '@/modules/gerovault/proposals/revokeModel';
import { proposalErrorText, summarySlot } from '@/modules/gerovault/proposals/proposalModel';
import { buildVaultSpend, parseAdaAmount, parseTokenQuantity, readRecipientAddress, utxoTotal, vaultUtxos, type SpendRecipient } from '@/modules/gerovault/spend/buildSpend';
import { bundleFileName, createUnsignedBundle, parseUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { isUntouchedForm, rebuildRecipients, type RebuildRecipient } from '@/modules/gerovault/proposals/proposalDisplay';
import { bundleExpirySlot } from '@/services/vaultProposals/proposalChecks';
import { errorText, needsPasswordToo, ownLabelOf, tokenName, unavailableKey } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { saveTextFile } from '@/modules/gerovault/spend/files';
import { reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { signerSupport } from '@/modules/gerovault/spend/signer';
import { requestVaultWitnessFile } from '@/modules/gerovault/spend/signClient';
import { clearSpendSession, spendSession, spendSessionKey, startSpendSession, updateSpendSession } from '@/modules/gerovault/spend/spendSession';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { addSignature, createWitnessFile, signingProgress, verifyWitnessFile, witnessesOf } from '@/modules/gerovault/spend/witnesses';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import SpendSignersCard from '@/modules/gerovault/spend/components/SpendSignersCard.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import VaultValue from '@/modules/gerovault/spend/components/VaultValue.vue';

defineOptions({ name: 'GerovaultSpend' });

interface TokenDraft { id: number; unit: string; quantity: string }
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
const support = computed(() => signerSupport(wallet.value));
const describe = (error: unknown) => errorText(error, t);

// 1. Propose
let nextId = 1;
const newRecipient = (): RecipientDraft => ({ id: nextId++, recipient: { entry: '', choice: null }, address: '', ada: '', tokens: [] });
const recipients = reactive<RecipientDraft[]>([newRecipient()]);
const fieldErrors = ref<Record<string, string>>({});
const buildError = ref<string | null>(null);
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
const tokenItems = computed(() => balance.value.tokens.map(token => ({
  title: `${tokenName(token) || t('gerovault.spend.tokenNameless')} (${token.policyId.slice(0, 8)})`,
  value: `${token.policyId}${token.assetNameHex}`,
})));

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
function addToken(recipient: RecipientDraft): void {
  recipient.tokens.push({ id: nextId++, unit: tokenItems.value[0]?.value ?? '', quantity: '' });
}
function removeToken(recipient: RecipientDraft, id: number): void {
  recipient.tokens = recipient.tokens.filter(token => token.id !== id);
}

async function loadUtxos(): Promise<void> {
  const current = ready.value;
  if (!current) return;
  utxoError.value = false;
  utxos.value = null;
  try {
    utxos.value = vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context);
  } catch {
    utxoError.value = true;
  }
}

/** The typed form as recipients, with an error under each field that does not read. */
function readForm(): SpendRecipient[] | null {
  const context = ready.value?.context;
  if (!context) return null;
  const errors: Record<string, string> = {};
  const read: SpendRecipient[] = [];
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
      try {
        if (!token.unit) throw new VaultSpendError('INVALID_AMOUNT', 'No token chosen');
        const unit = token.unit as Cardano.AssetId;
        assets.set(unit, (assets.get(unit) ?? 0n) + parseTokenQuantity(token.quantity));
      } catch (error) {
        errors[`${draft.id}.${token.id}`] = describe(error);
      }
    }
    read.push({ address, lovelace, assets });
  }
  fieldErrors.value = errors;
  return Object.keys(errors).length === 0 ? read : null;
}

// 2 to 4. Review, sign, share
const sessionKey = computed(() => (ready.value && walletId.value !== null ? spendSessionKey(walletId.value, ready.value.context.vaultId) : null));
const session = computed(() => (sessionKey.value ? spendSession(sessionKey.value) ?? null : null));
const review = ref<SpendReview | null>(null);
const phase = computed<'form' | 'review'>(() => (session.value && review.value ? 'review' : 'form'));
const progress = computed(() => (session.value && ready.value ? signingProgress(session.value.collection, ready.value.context) : null));
const ownSigned = computed(() => !!progress.value?.owners.some(o => o.participant.self && o.signed));
const signing = ref(false);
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
  const next = await reviewBundle(active.bundle, current.context, { currentSlot: currentSlot.value, knownVaults: current.knownVaults });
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
      protocolParameters: protocolParameters.value,
      currentSlot: currentSlot.value,
    });
    const bundle = await createUnsignedBundle(current.context, built, current.reader.txCbor);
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
    // Signs only the transaction the sheet on screen describes.
    if (!key || !current || !active || signing.value || review.value?.status !== 'ready' || review.value.txId !== active.bundle.txId) return;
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
      const verified = await verifyWitnessFile(file, active.bundle, current.context);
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
const rebuildOffer = shallowRef<{ from: string; drafts: RebuildRecipient[]; memo: string } | null>(null);

function fillFromProposal(from: string, drafts: readonly RebuildRecipient[], note: string): void {
  recipients.splice(0, recipients.length, ...drafts.map(draft => ({
    id: nextId++,
    recipient: rebuiltRecipient(draft.address),
    address: draft.address,
    ada: draft.ada,
    tokens: draft.tokens.map(token => ({ id: nextId++, unit: token.unit, quantity: token.quantity })),
  })));
  memo.value = note;
  fieldErrors.value = {};
  rebuilt.value = true;
  rebuiltFrom.value = from;
  rebuildOffer.value = null;
}
function useRebuildOffer(): void {
  const offer = rebuildOffer.value;
  if (offer) fillFromProposal(offer.from, offer.drafts, offer.memo);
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
    if (isUntouchedForm(recipients.map(r => ({ ...r, address: r.recipient.entry }))) && memo.value.trim() === '') fillFromProposal(from, drafts, old.memo);
    else rebuildOffer.value = { from, drafts, memo: old.memo };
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
    const proposed = await proposals.propose(id, current.context.vaultId, { bundle: active.bundle, memo: memo.value.trim(), ...(witnessFile ? { witnessFile } : {}), ...(rebuiltFrom.value ? { rebuiltFrom: rebuiltFrom.value } : {}) });
    clearSpendSession(key);
    memo.value = '';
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
.gerovault-spend__token {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--g-s-2);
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
