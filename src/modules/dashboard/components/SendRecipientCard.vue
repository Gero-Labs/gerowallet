<template>
  <v-expansion-panels
    :model-value="isExpanded ? 0 : undefined"
    class="recipient-panel"
    flat
    :readonly="!canDelete"
    @update:model-value="onPanelChange"
  >
    <v-expansion-panel class="recipient-panel__panel">
      <!-- ─── Header ─── -->
      <v-expansion-panel-title class="recipient-panel__header" disable-icon-rotate>
        <div class="header-left">
          <span class="header-number">#{{ index + 1 }}</span>
          <span v-if="!isExpanded && displayAddress" class="collapsed-address ml-2">
            {{ displayAddress }}
          </span>
        </div>
        <template v-slot:actions>
          <v-chip v-if="!isExpanded && totalAdaDisplay" size="x-small" color="#00DFF330" text-color="var(--g-accent)" class="mr-1">
            {{ totalAdaDisplay }}
          </v-chip>
          <!-- Action buttons (only when expanded) -->
          <v-tooltip location="bottom" v-if="isExpanded"  content-class="custom-tooltip">
            <template v-slot:activator="{ props: activatorProps }">
              <v-btn icon variant="text" size="x-small" v-bind="activatorProps"  @click.stop="$emit('duplicate')">
                <v-icon style="font-size: 13px;" color="var(--g-text-3)">mdi-content-duplicate</v-icon>
              </v-btn>
            </template>
            <span>{{ $t('wallet.duplicateRecipient') }}</span>
          </v-tooltip>
          <v-tooltip location="bottom" v-if="isExpanded && canDelete"  content-class="custom-tooltip">
            <template v-slot:activator="{ props: activatorProps }">
              <v-btn icon variant="text" size="x-small" v-bind="activatorProps"  @click.stop="$emit('remove')">
                <v-icon style="font-size: 13px;" color="error">mdi-trash-can-outline</v-icon>
              </v-btn>
            </template>
            <span>{{ $t('wallet.removeRecipient') }}</span>
          </v-tooltip>
          <v-icon v-if="!isExpanded" size="x-small" style="opacity: 0.25;">mdi-chevron-down</v-icon>
        </template>
      </v-expansion-panel-title>

      <!-- ─── Body ─── -->
      <v-expansion-panel-text class="recipient-panel__content">
        <!-- Address row: [Address field] [Contacts] [QR] -->
        <div class="address-row">
          <!-- Address text field (single line) -->
          <v-text-field
            v-if="loggedWallet"
            v-model="localAddress"
            :placeholder="isMainnetCardano ? $t('wallet.enterRecipientOrHandle') : $t('wallet.enterRecipientAddress')"
            variant="outlined"
            density="compact"
            hide-details
            class="address-input"
            :error="!!linkError || (!!localAddress && !resolving && rules.recipientRules(loggedWallet.chain, loggedWallet.network)(localAddress) !== true)"
            :loading="resolving"
            :suffix="resolvedSuffix"
            @update:model-value="resolveAddress"
            color="var(--g-accent)"
          >
            <!-- Handle image prepended inside input when resolved -->
            <template v-slot:prepend-inner>
              <v-avatar v-if="handleAsset && handleAsset.img" size="20" class="mr-1" style="margin-top: -2px;">
                <v-img :src="handleAsset.img"  />
              </v-avatar>
            </template>
            <template v-slot:append-inner>
              <div class="address-append-icons">
                <!-- 1. Clear (always leftmost when visible) -->
                <v-icon
                  v-if="localAddress && !resolving"
                  color="var(--g-text-1)"
                  style="font-size: 14px; cursor: pointer; opacity: 0.6;"
                  @click="localAddress = ''; resolveAddress('')"
                >mdi-close</v-icon>
                <!-- 2. Status: loading or error -->
                <v-progress-circular v-if="resolving" color="var(--g-text-1)" size="14" width="2" indeterminate />
                <v-icon v-else-if="resolvedFailed" color="error" style="font-size: 14px;">mdi-alert</v-icon>
                <!-- 3. Save to contacts (rightmost) -->
                <v-tooltip location="bottom" v-if="canSaveContact && !resolving"  content-class="custom-tooltip">
                  <template v-slot:activator="{ props: activatorProps }">
                    <v-icon
                      :color="isAlreadyContact ? 'var(--g-accent)' : 'var(--g-text-3)'"
                      style="font-size: 14px; cursor: pointer;"
                      v-bind="activatorProps"

                      @click.stop="isAlreadyContact ? null : saveCurrentAsContact()"
                    >{{ isAlreadyContact ? 'mdi-bookmark' : 'mdi-bookmark-plus-outline' }}</v-icon>
                  </template>
                  <span>{{ isAlreadyContact ? $t('wallet.contactSaved') : $t('wallet.saveContact') }}</span>
                </v-tooltip>
              </div>
            </template>
          </v-text-field>

          <!-- Contact book button -->
          <v-btn
            icon variant="text"
            size="small"
            class="address-row__icon-btn"
            @click="contactsDialog = true"
          >
            <v-icon size="small" color="var(--g-accent)">mdi-book-open-variant-outline</v-icon>
          </v-btn>

          <!-- Contacts dialog -->
          <v-dialog v-model="contactsDialog" max-width="480" scrim="var(--g-scrim-soft)" :opacity="0.7">
            <v-card class="contacts-dialog-card">
              <v-card-title class="contacts-dialog-header">
                <v-icon size="small" color="var(--g-accent)" class="mr-2">mdi-book-open-variant-outline</v-icon>
                {{ $t('wallet.contacts') }}
                <v-spacer />
                <v-btn icon variant="text" size="small" @click="contactsDialog = false">
                  <v-icon>mdi-window-close</v-icon>
                </v-btn>
              </v-card-title>

              <v-card-text class="contacts-dialog-body">
                <!-- Add contact form -->
                <div class="add-contact-form">
                  <v-text-field
                    v-model="newContactName"
                    :placeholder="$t('wallet.contactName')"
                    variant="outlined" density="compact" hide-details
                    class="add-contact-input mr-2"
                  />
                  <v-text-field
                    v-model="newContactAddress"
                    :placeholder="$t('wallet.address')"
                    variant="outlined" density="compact" hide-details
                    class="add-contact-input mr-2"
                  />
                  <v-btn
                    icon variant="text" size="small"
                    color="var(--g-accent)"
                    :disabled="!newContactName || !newContactAddress"
                    @click="addNewContact()"
                  >
                    <v-icon size="small">mdi-plus</v-icon>
                  </v-btn>
                </div>

                <v-divider class="my-2" style="border-color: var(--g-hairline-1);" />

                <!-- Contact list -->
                <template v-if="contacts && Object.values(contacts).length > 0">
                  <div
                    v-for="contact in Object.values(contacts)"
                    :key="contact.address"
                    class="contact-item"
                  >
                    <div class="contact-item__info" @click="selectContact(contact)" style="flex: 1; cursor: pointer;">
                      <span class="contact-item__name">{{ contact.name || $t('wallet.unnamed') }}</span>
                      <span class="contact-item__address">{{ filters.truncate(contact.address) }}</span>
                    </div>
                    <v-btn icon variant="text" size="x-small" @click.stop="deleteContact(contact.address)" class="ml-1">
                      <v-icon size="x-small" color="error">mdi-trash-can-outline</v-icon>
                    </v-btn>
                  </div>
                </template>
                <div v-else class="contacts-empty">
                  <v-icon size="40" color="var(--g-text-3)" class="mb-3">mdi-book-open-variant-outline</v-icon>
                  <div>{{ $t('wallet.noContacts') }}</div>
                </div>
              </v-card-text>
            </v-card>
          </v-dialog>

          <!-- QR scan button -->
          <v-btn
            icon variant="text"
            size="small"
            class="address-row__icon-btn"
            @click="qrScanDialog = true"
          >
            <v-icon size="small" color="var(--g-accent)">mdi-qrcode</v-icon>
          </v-btn>
          <QRAddressScannerDialog
            :isOpen="qrScanDialog"
            :chain="loggedWallet && loggedWallet.chain"
            :network="loggedWallet && loggedWallet.network"
            @close="qrScanDialog = false"
            @scan="onQRScan"
          />
        </div>

        <!-- A CIP-13 payment link (issue 1875): why it was refused, or that it filled the form. -->
        <p v-if="linkError" class="t-caption link-note link-note--error" role="alert" data-test="payment-link-error">{{ linkError }}</p>
        <p v-else-if="linkNote" class="t-caption link-note" role="status" data-test="payment-link-note">
          {{ linkNote.amount ? $t('paymentLink.filled', { amount: linkNote.amount }) : $t('paymentLink.filledAddress') }}
          <span v-if="linkNote.ignored" class="link-note__ignored">{{ $t('paymentLink.ignored', { names: linkNote.ignored }) }}</span>
        </p>

        <!-- Duplicate address warning -->
        <div v-if="duplicateOfIndex !== undefined" class="duplicate-warning">
          <v-icon size="x-small" color="warning" class="mr-1">mdi-alert-outline</v-icon>
          {{ $t('wallet.duplicateAddress', { n: duplicateOfIndex + 1 }) }}
        </div>

        <!-- Assets section (shown only when address is valid) -->
        <div class="assets-section">
          <AssetsToSendStep
            ref="assetsStepRef"
            :model-value="assetsModel"
            :tokens="availableTokens"
            :excluded-collectible-fingerprints="excludedCollectibleFingerprints"
            :compact="true"
            @update:model-value="onAssetsInput"
            @setMax="onSetMax"
            @openCollectiblesDialog="collectiblesDialogOpen = true"
            @sendEntireWallet="$emit('sendEntireWallet')"
          />
          <SelectCollectiblesDialog
            :isOpen="collectiblesDialogOpen"
            :collections="assetsStepRef?.collections || []"
            :selectedCollectibles="assetsStepRef?.selectedCollectibles || []"
            @close="collectiblesDialogOpen = false"
            @update:selectedCollectibles="onCollectiblesUpdate"
          />
        </div>
      </v-expansion-panel-text>
    </v-expansion-panel>
  </v-expansion-panels>
</template>

<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ref, computed, watch } from 'vue';
import { toRefs } from 'vue';
import debounce from 'lodash/debounce';
import AssetsToSendStep from './AssetsToSendStep.vue';
import SelectCollectiblesDialog from '@/modules/dashboard/dialogs/SelectCollectiblesDialog.vue';
import QRAddressScannerDialog from '@/modules/dashboard/dialogs/QRAddressScannerDialog.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { CIP13_REFUSAL_KEYS, isCip13Link, parseCip13, type Cip13Payment } from '@/shared/utils/cip13';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import type { SendRecipient, Token } from '@/models/send-flow.types';
import adaHandleApi from '@/api/ada-handle.api';
import rules from '@/utils/rules';
import filters from '@/shared/utils/filters';
import { isPaymentAddress } from '@/chrome/serialization';
import networks from '@/utils/networks';
import assets from '@/utils/assets';
import { addOrUpdateContact, removeContact } from '@/db/wallet-db';

interface Props {
  recipient: SendRecipient;
  index: number;
  isExpanded: boolean;
  canDelete: boolean;
  showHeader: boolean;
  availableTokens: (Token & { balance?: string | number; name?: string; img?: string })[];
  excludedCollectibleFingerprints?: Set<string>;
  duplicateOfIndex?: number;
}

const props = withDefaults(defineProps<Props>(), {
  showHeader: false,
});
const emit = defineEmits<{
  (e: 'expand'): void;
  (e: 'update:recipient', value: SendRecipient): void;
  (e: 'duplicate'): void;
  (e: 'remove'): void;
  (e: 'setMax', payload: { tokenIndex: number }): void;
  (e: 'sendEntireWallet'): void;
}>();

const { loggedWallet, contacts } = toRefs(walletStore);
const { t } = useTranslation();

const assetsStepRef = ref<InstanceType<typeof AssetsToSendStep> | null>(null);
const collectiblesDialogOpen = ref<boolean>(false);

const localAddress = ref<string>(props.recipient.address);
const resolving = ref<boolean>(false);
const resolvedFailed = ref<boolean>(false);
const handleAsset = ref<{ name?: string; img?: string } | null>(null);
const contactsDialog = ref<boolean>(false);
const qrScanDialog = ref<boolean>(false);
/** Set when the address came from a payment link: the amount it filled and what it ignored. */
const linkNote = ref<{ amount?: string; ignored: string } | null>(null);
/** Why a pasted or typed payment link was not taken. */
const linkError = ref('');

const isMainnetCardano = computed(() =>
  loggedWallet.value?.chain === Blockchain.CARDANO &&
  loggedWallet.value?.network === Network.MAINNET
);

const nativeTicker = computed(() =>
  networks.resolveCurrencyTicker(loggedWallet.value?.chain, loggedWallet.value?.network)
);

const displayAddress = computed(() => {
  const addr = props.recipient.address || props.recipient.resolvedAddress || '';
  return filters.truncate(addr);
});

const resolvedSuffix = computed(() => {
  const raw = localAddress.value || '';
  const resolved = props.recipient.resolvedAddress;
  // Only show suffix when the input is an ADA handle that resolved to a different address
  if (!resolved || !raw.startsWith('$') || raw === resolved) return '';
  return `(${filters.truncate(resolved)})`;
});

const totalAdaDisplay = computed(() => {
  const adaToken = props.recipient.selectedTokens.find(t => t.ticker === nativeTicker.value);
  if (!adaToken || !Number(adaToken.quantity)) return '';
  return `${adaToken.quantity} ${nativeTicker.value}`;
});

const assetsModel = computed(() => ({
  selectedTokens: props.recipient.selectedTokens,
  selectedCollectibles: props.recipient.selectedCollectibles,
  minAda: props.recipient.minAda,
  adaShortage: props.recipient.adaShortage,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  lockedForTokens: (props.recipient as any).lockedForTokens || 0,
}));

function emitAddress(paymentAddress: string, rawInput: string, resolved: boolean) {
  emit('update:recipient', {
    ...props.recipient,
    address: rawInput,
    resolvedAddress: resolved ? paymentAddress : (isPaymentAddress(rawInput) ? rawInput : null),
  });
}

function onAssetsInput(val: { selectedTokens?: SendRecipient['selectedTokens']; selectedCollectibles?: SendRecipient['selectedCollectibles'] }) {
  emit('update:recipient', {
    ...props.recipient,
    selectedTokens: val.selectedTokens ?? props.recipient.selectedTokens,
    selectedCollectibles: val.selectedCollectibles ?? props.recipient.selectedCollectibles,
  });
}

function onSetMax(tokenIndex: number) {
  emit('setMax', { tokenIndex });
}

function onCollectiblesUpdate(collectibles: any[]) {
  if (assetsStepRef.value) {
    assetsStepRef.value.updateCollectibles(collectibles);
  }
}

const resolveAdaHandle = debounce(async (val: string) => {
  if (val.length <= 1) {
    resolvedFailed.value = true;
    return;
  }
  resolving.value = true;
  try {
    const res = await adaHandleApi.resolve(val.replace('$', ''));
    if (res.status === 200 && res.data?.resolved_addresses?.ada) {
      handleAsset.value = { name: res.data.name, img: assets.resolveIcon(res.data.image) };
      resolvedFailed.value = false;
      const resolved = res.data.resolved_addresses.ada;
      emitAddress(resolved, val, true);
    } else {
      resolvedFailed.value = true;
      handleAsset.value = null;
      emitAddress('', val, false);
    }
  } catch {
    resolvedFailed.value = true;
    handleAsset.value = null;
    emitAddress('', val, false);
  } finally {
    resolving.value = false;
  }
}, 1000);

/**
 * A CIP-13 payment link (issue 1875): the address, and its ADA amount on this card's ADA line. The
 * address is then checked like any typed one; nothing is sent from a link.
 */
function applyPaymentLink(payment: Cip13Payment) {
  localAddress.value = payment.address;
  const selectedTokens = payment.amountAda
    ? props.recipient.selectedTokens.map(token => (token.ticker === nativeTicker.value ? { ...token, quantity: payment.amountAda! } : token))
    : props.recipient.selectedTokens;
  emit('update:recipient', {
    ...props.recipient,
    address: payment.address,
    resolvedAddress: isPaymentAddress(payment.address) ? payment.address : null,
    selectedTokens,
  });
  linkNote.value = {
    ...(payment.amountAda ? { amount: `${payment.amountAda} ${nativeTicker.value}` } : {}),
    ignored: payment.ignored.join(', '),
  };
}

function resolveAddress(val: string | null) {
  const address = val || '';
  handleAsset.value = null;
  resolvedFailed.value = false;
  linkNote.value = null;
  linkError.value = '';
  if (loggedWallet.value?.chain === Blockchain.CARDANO && isCip13Link(address)) {
    const read = parseCip13(address, loggedWallet.value?.network === Network.MAINNET);
    if (read.ok) applyPaymentLink(read.payment);
    else linkError.value = t(CIP13_REFUSAL_KEYS[read.refusal]);
    return;
  }
  if (address.startsWith('$') && isMainnetCardano.value) {
    resolveAdaHandle(address);
  } else {
    emitAddress(address, address, false);
  }
}

function onQRScan(address: string, payment?: Cip13Payment) {
  localAddress.value = address;
  handleAsset.value = null;
  qrScanDialog.value = false;
  linkNote.value = null;
  linkError.value = '';
  if (payment) applyPaymentLink(payment);
  else emitAddress(address, address, false);
}

function selectContact(item: { handle?: string; address: string; name?: string }) {
  contactsDialog.value = false;
  if (item.handle && isMainnetCardano.value) {
    localAddress.value = item.handle;
    resolveAdaHandle(item.handle);
  } else {
    localAddress.value = item.address;
    emitAddress(item.address, item.address, false);
  }
}

// ─── Contacts management ───

const newContactName = ref('');
const newContactAddress = ref('');

/** The resolved payment address for the current input */
const currentPaymentAddress = computed(() =>
  props.recipient.resolvedAddress || (isPaymentAddress(localAddress.value) ? localAddress.value : '')
);

/** Whether the address field has a valid address that can be saved */
const canSaveContact = computed(() => !!currentPaymentAddress.value);

/** Whether the current address is already in contacts */
const isAlreadyContact = computed(() =>
  !!currentPaymentAddress.value && !!contacts.value?.[currentPaymentAddress.value]
);

/** Save the current recipient address as a contact */
async function saveCurrentAsContact() {
  const addr = currentPaymentAddress.value;
  if (!addr || !loggedWallet.value) return;
  const handle = localAddress.value.startsWith('$') ? localAddress.value : undefined;
  const name = handleAsset.value?.name || '';
  const contact = { address: addr, name, handle };
  contacts.value[addr] = contact;
  await addOrUpdateContact(loggedWallet.value.id, contact);
}

/** Add a new contact from the dialog form */
async function addNewContact() {
  if (!newContactName.value || !newContactAddress.value || !loggedWallet.value) return;
  const contact = { address: newContactAddress.value, name: newContactName.value, handle: undefined };
  contacts.value[newContactAddress.value] = contact;
  await addOrUpdateContact(loggedWallet.value.id, contact);
  newContactName.value = '';
  newContactAddress.value = '';
}

/** Delete a contact */
async function deleteContact(address: string) {
  if (!loggedWallet.value) return;
  delete contacts.value[address];
  await removeContact(loggedWallet.value.id, address);
}

watch(() => props.recipient.address, (newVal) => {
  if (newVal !== localAddress.value) {
    localAddress.value = newVal;
    if (!newVal) {
      handleAsset.value = null;
      resolvedFailed.value = false;
    }
  }
});

const cardTotalAmounts = computed(() => assetsStepRef.value?.totalAmounts ?? null);

function onPanelChange(val: number | undefined) {
  if (val === 0 && !props.isExpanded) {
    emit('expand');
  } else if (val === undefined && props.isExpanded) {
    // Panel closed — but we let parent control this via isExpanded prop
    // Don't collapse on click — parent manages accordion
  }
}

defineExpose({ cardTotalAmounts });
</script>

<style scoped lang="scss">
/* ─── Expansion panel ─── */
.recipient-panel {
  margin-bottom: 6px !important;
}

.recipient-panel__panel {
  @include g-glass-tier(true);
  /* Opaque surface, NOT a low-alpha white: the dialog is translucent glass
     (blur + saturate), so a near-transparent card bled the bright page behind
     it through as a light-grey wash. Solid --g-surface blocks that; the inner
     input/token rows (--g-raised) still read as raised insets. */
  /* No static hairline: the solid --g-surface (vs the glass dialog) already
     delineates the card, and the inner outlined address field carried a second,
     parallel border — the outer one just doubled up. Keep a transparent border
     so the expanded-state accent highlight below still has something to color. */
  border: 1px solid transparent !important;
  border-radius: var(--g-r-card) !important;
  transition: border-color 0.2s ease;
}

.recipient-panel :deep(.v-expansion-panel--active) {
  border-color: color-mix(in srgb, var(--g-accent) 12%, transparent) !important;
}

.recipient-panel :deep(.v-expansion-panel::before) {
  box-shadow: none !important;
}

.recipient-panel__header {
  min-height: 40px !important;
  padding: 0 12px !important;
}

.recipient-panel__header :deep(.v-expansion-panel-header__icon) {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: 0 !important;
}

.recipient-panel__content :deep(.v-expansion-panel-content__wrap) {
  padding: 0 12px 12px !important;
}

.header-left {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
}

.header-number {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--g-r-chip);
  background: color-mix(in srgb, var(--g-accent) 10%, transparent);
  color: var(--g-accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: -0.2px;
  margin-right: 6px;
}

.collapsed-address {
  color: var(--g-text-3);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ─── Address row ─── */
.address-row {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

.address-row__icon-btn {
  width: 32px !important;
  height: 32px !important;
  min-height: 28px !important;
  flex-shrink: 0;
}

.address-input {
  flex: 1;
  min-width: 0;
}

.address-input :deep(.v-field) {
  --v-input-control-height: 32px;
  --v-field-padding-start: 0px;
  --v-field-padding-end: 0px;
  --v-field-input-padding-top: 0px;
  --v-field-input-padding-bottom: 0px;
  background-color: var(--g-raised) !important;
  border-radius: var(--g-r-control);
  min-height: 32px !important;
  padding: 0 8px !important;
}

.address-input :deep(input.v-field__input) {
  min-height: 32px;
  font-size: 12px;
  padding: 4px 0;
}

.address-input :deep(.v-field__outline) {
  color: transparent;
  --v-field-border-width: 1px;
}

.address-input :deep(.v-text-field__suffix) {
  font-size: 11px;
}

.address-input :deep(.v-field:hover .v-field__outline) {
  color: var(--g-hairline-2);
}

.address-input :deep(.v-field--error .v-field__outline) {
  color: var(--g-error);
}

.address-append-icons {
  display: flex;
  align-items: center;
  gap: 4px;
}

.address-input :deep(.v-field--focused:not(.v-field--error) .v-field__outline) {
  color: var(--g-accent);
}

/* ─── Handle resolved address ─── */
.resolved-address-text {
  white-space: normal;
  font-size: 11px;
  word-break: break-all;
  color: var(--g-text-3);
}

/* ─── Duplicate address warning ─── */
.duplicate-warning {
  display: flex;
  align-items: center;
  font-size: 11px;
  color: var(--g-warning);
  padding: 4px 4px 0;
}

/* ─── Assets section ─── */
.assets-section {
  margin-top: 10px;
}

/* ─── Contacts dialog ─── */
.contacts-dialog-card {
  @include g-glass-overlay(true);
  border: 1px solid var(--g-hairline-2) !important;
  border-radius: var(--g-r-sheet) !important;
}

.contacts-dialog-header {
  font-size: 16px !important;
  font-weight: 600;
  padding: 16px 20px 8px !important;
}

.contacts-dialog-body {
  padding: 8px 12px 16px !important;
  max-height: 360px;
  overflow-y: auto;
}

.contact-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-radius: var(--g-r-control);
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.contact-item:hover {
  background-color: var(--g-tint-04);
}

.contact-item__info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.contact-item__name {
  font-size: 13px;
  font-weight: 500;
  color: var(--g-text-1);
}

.contact-item__address {
  font-size: 11px;
  color: var(--g-text-3);
  font-family: var(--g-font-mono);
}

.contacts-empty {
  text-align: center;
  padding: 32px 16px;
  color: var(--g-text-3);
  font-size: 13px;
}

/* ─── Add contact form ─── */
.add-contact-form {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 0;
}

.add-contact-input {
  flex: 1;
  min-width: 0;
}

.add-contact-input :deep(.v-field) {
  --v-input-control-height: 32px;
  --v-field-input-padding-top: 0px;
  --v-field-input-padding-bottom: 0px;
  background-color: var(--g-raised) !important;
  border-radius: var(--g-r-control);
  min-height: 32px !important;
  padding: 0 8px !important;
}

.add-contact-input :deep(input.v-field__input) {
  min-height: 32px;
  font-size: 12px;
}

.add-contact-input :deep(.v-field__outline) {
  color: transparent;
}

/* ─── Save contact icon ─── */
.save-contact-icon {
  cursor: pointer;
  transition: color 0.15s ease;
}

.save-contact-icon:hover {
  color: var(--g-accent) !important;
}

.link-note {
  margin: var(--g-s-1) 0 0;
  color: var(--g-text-2);

  &--error {
    color: var(--g-error);
  }
}

.link-note__ignored {
  display: block;
  color: var(--g-text-3);
}
</style>
