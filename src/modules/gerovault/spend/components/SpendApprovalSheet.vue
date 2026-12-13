<template>
  <section class="approval-sheet" :class="nested ? 'glass-tier approval-sheet--nested' : 'glass-panel'" :aria-label="$t('gerovault.spend.sheet.title')" data-test="approval-sheet">
    <h2 v-if="!nested" class="t-heading approval-sheet__title">{{ $t('gerovault.spend.sheet.title') }}</h2>

    <template v-if="review.status === 'refused'">
      <GNote tone="error" icon="mdi-alert-outline" role="alert" data-test="sheet-refused">
        <p class="approval-sheet__note-lead">{{ $t('gerovault.spend.sheet.refused') }}</p>
        <ul class="approval-sheet__reasons">
          <li v-for="(refusal, i) in review.refusals" :key="i">
            {{ $t(refusalKey(refusal.code), { code: refusal.code }) }}
            <span v-if="details" class="g-mono approval-sheet__path">{{ refusal.path }}{{ refusal.detail ? ` ${refusal.detail}` : '' }}</span>
          </li>
        </ul>
      </GNote>
    </template>

    <template v-else>
      <div v-if="!nested" class="approval-sheet__proven t-caption" role="status" data-test="sheet-proven">
        <v-icon size="14" aria-hidden="true">mdi-check</v-icon>
        <span>{{ $t('gerovault.spend.sheet.proven', { count: review.inputCount }) }}</span>
      </div>

      <!-- The vault's dated backup path is open (GV-70): its backup holders can spend alone too. -->
      <GNote v-if="backupOpenSinceMs !== undefined" tone="warning" icon="mdi-calendar-alert" role="status" data-test="sheet-backup-open">
        {{ $t('gerovault.spend.sheet.backupOpen', { date: new Date(backupOpenSinceMs).toLocaleString() }) }}
      </GNote>
      <!-- A close-out sweep (GV-91): labelled from the transaction itself, never from the note. -->
      <div v-if="review.sweep" class="approval-sheet__close-out" data-test="sheet-close-out">
        <span class="approval-sheet__close-out-pill">{{ $t('gerovault.spend.sheet.closeOut') }}</span>
        <span class="t-caption">{{ review.sweepKeeps ? $t('gerovault.spend.sheet.closeOutKeepsHint', { amount: adaText(review.sweepKeeps) }) : $t('gerovault.spend.sheet.closeOutHint') }}</span>
      </div>

      <!-- In short (GV-101): every payment on one line, the fee, and the total leaving the vault. The
           detail below says the same thing payment by payment; nothing on this sheet is counted twice. -->
      <section v-if="outgoing.length > 0" class="approval-sheet__summary" :aria-labelledby="summaryId" data-test="sheet-summary">
        <h3 :id="summaryId" class="t-label approval-sheet__summary-title">{{ $t('gerovault.sheet.inShort') }}</h3>
        <ul class="approval-sheet__summary-list">
          <li v-for="(output, i) in outgoing" :key="output.index" class="approval-sheet__summary-line" data-test="sheet-summary-payment">
            <span class="t-body-sm approval-sheet__muted">{{ outgoing.length > 1 ? $t('gerovault.sheet.paymentTo', { n: i + 1, name: payeeName(output) }) : $t('gerovault.sheet.sendTo', { name: payeeName(output) }) }}</span>
            <VaultValueSummary :value="output.value" class="t-body-sm approval-sheet__strong" />
          </li>
          <li class="approval-sheet__summary-line">
            <span class="t-body-sm approval-sheet__muted">{{ $t('gerovault.spend.sheet.fee') }}</span>
            <span class="t-body-sm g-num approval-sheet__strong" data-test="sheet-fee">{{ $t('gerovault.spend.ada', { amount: adaText(review.fee) }) }}</span>
          </li>
          <li v-if="review.stake.certificates.length > 0 || review.stake.withdrawnLovelace > 0n" class="approval-sheet__summary-line">
            <span class="t-body-sm approval-sheet__muted">{{ $t('gerovault.sheet.alsoStaking') }}</span>
            <span></span>
          </li>
        </ul>
        <div class="approval-sheet__total" data-test="sheet-total">
          <span class="t-body approval-sheet__strong">{{ $t('gerovault.spend.sheet.leaves') }}</span>
          <span class="approval-sheet__total-value">
            <VaultValueSummary :value="review.leaves" sign="−" class="t-body-lg approval-sheet__strong" />
            <span class="t-caption approval-sheet__muted">{{ $t('gerovault.sheet.totalHint') }}</span>
          </span>
        </div>
      </section>

      <PublicMessage :lines="review.summary?.publicMessage" context="approval" />
      <!-- A stake or DUST operation: what it does, by name; it pays nothing out of the vault. -->
      <OperationSheetRows
        v-if="review.operation"
        :operation="review.operation"
        :fee="review.fee"
        :own-collateral-address-hex="ownCollateralAddressHex"
        :collateral-provider="collateralProvider"
        :details="details"
      />

      <dl v-else class="approval-sheet__rows">
        <!-- A proposal that pays nobody (staking, a vote, a revoke): what leaves is its fee and deposits. -->
        <div v-if="outgoing.length === 0" class="approval-sheet__row approval-sheet__row--lead">
          <dt class="t-body">{{ $t('gerovault.spend.sheet.leaves') }}</dt>
          <dd class="approval-sheet__leaves">
            <VaultValue :value="review.leaves" emphasis negative :details="details" align-end />
          </dd>
        </div>

        <div v-for="(output, i) in outgoing" :key="output.index" class="approval-sheet__row approval-sheet__row--stack" data-test="sheet-output">
          <dt class="t-body">
            <span v-if="outgoing.length > 1" class="t-label approval-sheet__payment-number">{{ $t('gerovault.sheet.paymentOf', { n: i + 1, total: outgoing.length }) }}</span>
            {{ output.kind === 'other_vault'
              ? $t('gerovault.spend.sheet.toVault', { name: vaultName(output) })
              : output.kind === 'vault_script_other_stake'
                ? $t('gerovault.spend.sheet.toVaultScriptOtherStake')
                : handleChecks.get(output.index)
                  ? $t('gerovault.spend.sheet.toContact', { name: handleChecks.get(output.index)!.handle })
                  : bookEntry(output)
                    ? $t('gerovault.spend.sheet.toContact', { name: displayLabel(bookEntry(output)!.label) })
                    : contactName(output)
                      ? $t('gerovault.spend.sheet.toContact', { name: contactName(output) })
                      : $t('gerovault.spend.sheet.to') }}
            <!-- A label never replaces the address, and says where it came from (GV-62). -->
            <span v-if="output.kind === 'other_vault'" class="t-caption approval-sheet__label-source" data-test="sheet-label-source">
              {{ $t('gerovault.spend.sheet.labelSource') }}
            </span>
            <!-- A handle the proposal names (GV-102), looked up again on this device. -->
            <StateChip v-if="handleChecks.get(output.index)" :tone="checkTone(handleChecks.get(output.index)!.check)" class="approval-sheet__handle-chip" data-test="sheet-handle-check">
              {{ $t(checkKey(handleChecks.get(output.index)!.check)) }}
            </StateChip>
            <!-- The vault's shared address book (GV-33): an owner's name for the address, never proof, never a rule. -->
            <span v-if="output.kind === 'external' && bookEntry(output)" class="t-caption approval-sheet__label-source" data-test="sheet-book-source">
              {{ bookEntry(output)!.byYou ? $t('gerovault.spend.sheet.bookSourceYou') : $t('gerovault.spend.sheet.bookSource', { name: bookAuthor(bookEntry(output)!) }) }}
            </span>
            <!-- This device's own contact is never hidden by a co-owner's name: shown beside it when they differ. -->
            <span v-if="output.kind === 'external' && bookEntry(output) && contactName(output) && contactName(output) !== displayLabel(bookEntry(output)!.label)" class="t-caption approval-sheet__label-source" data-test="sheet-also-contact">
              {{ $t('gerovault.spend.sheet.alsoContact', { name: contactName(output) }) }}
            </span>
            <!-- A contact name is this device's label, never proof of who holds the address. -->
            <span v-else-if="output.kind === 'external' && !bookEntry(output)" class="t-caption approval-sheet__label-source" data-test="sheet-contact-source">
              {{ contactName(output) ? $t('gerovault.spend.sheet.contactSource') : $t('gerovault.spend.sheet.notContact') }}
            </span>
          </dt>
          <dd class="approval-sheet__destination">
            <ChunkedAddress :address="output.address" />
            <template v-if="handleChecks.get(output.index)?.check.state === 'changed'">
              <GNote role="alert" data-test="sheet-handle-changed">
                {{ $t('gerovault.spend.sheet.handleChanged', { handle: handleChecks.get(output.index)!.handle, tail: tailOf(handleChecks.get(output.index)!.check) }) }}
              </GNote>
              <label class="t-body-sm approval-sheet__ack">
                <input v-model="acknowledged" type="checkbox" :value="output.index" data-test="sheet-handle-ack">
                {{ $t('gerovault.spend.sheet.handleAck') }}
              </label>
            </template>
            <p v-else-if="handleChecks.get(output.index)?.check.state === 'unchecked'" class="t-caption approval-sheet__label-source" data-test="sheet-handle-unchecked">
              {{ $t('gerovault.spend.sheet.handleUnchecked', { handle: handleChecks.get(output.index)!.handle }) }}
            </p>
            <VaultAssetLines
              :value="output.value"
              :details="details"
              :ada-note="output.value.tokens.length > 0 ? $t('gerovault.sheet.adaWithTokens') : ''"
              compact
              class="approval-sheet__assets"
            />
            <!-- A destination no owner named in the vault's book: a warning to check it, nothing it blocks. -->
            <GNote v-if="output.kind === 'external' && addressBook && !bookEntry(output)" icon="mdi-alert-outline" data-test="sheet-book-new">
              {{ $t('gerovault.spend.sheet.bookNew') }}
            </GNote>
            <!-- A name from the proposer, or a new one, is the one a takeover of one owner's device would add. -->
            <GNote v-else-if="bookEntry(output)?.caution" icon="mdi-alert-outline" data-test="sheet-book-caution">
              {{ $t('gerovault.spend.sheet.bookCaution', { name: bookAuthor(bookEntry(output)!), date: bookDate(bookEntry(output)!) }) }}
            </GNote>
            <GNote v-if="bookEntry(output) && bookNameTwice(bookEntry(output)!)" icon="mdi-alert-outline" data-test="sheet-book-twice">
              {{ $t('gerovault.spend.sheet.bookTwice') }}
            </GNote>
            <GNote v-for="warning in warningsFor(output.index)" :key="warning.code" icon="mdi-alert-outline">
              {{ $t(warningKey(warning.code)) }}
            </GNote>
          </dd>
        </div>

        <!-- The vault's own staking (GV-17, GV-31): each certificate in body order, with its pool and deposit. -->
        <div v-for="(certificate, i) in review.stake.certificates" :key="`stake-${i}`" class="approval-sheet__row approval-sheet__row--stack" data-test="sheet-stake">
          <dt class="t-body">{{ $t(stakeKey(certificate)) }}</dt>
          <dd class="approval-sheet__destination">
            <span v-if="'pool' in certificate" class="g-mono t-caption approval-sheet__pool" data-test="sheet-stake-pool">{{ certificate.pool.poolId }}</span>
            <span v-if="'drep' in certificate" :class="certificate.drep.kind === 'key' || certificate.drep.kind === 'script' ? 'g-mono t-caption approval-sheet__pool' : 't-body approval-sheet__value'" data-test="sheet-stake-drep">
              {{ certificate.drep.kind === 'always_abstain'
                ? $t('governance.status.abstaining.title')
                : certificate.drep.kind === 'always_no_confidence' ? $t('governance.status.noConfidence.title') : certificate.drep.drepId }}
            </span>
            <span v-if="'deposit' in certificate" class="t-body g-num approval-sheet__value" data-test="sheet-stake-deposit">
              {{ $t(certificate.kind === 'drep_registration' ? 'gerovault.spend.sheet.drep.deposit' : 'gerovault.spend.sheet.stake.deposit', { amount: adaText(certificate.deposit.lovelace) }) }}
            </span>
            <span v-if="'anchor' in certificate && certificate.anchor" class="t-caption approval-sheet__pool" data-test="sheet-drep-anchor">{{ certificate.anchor.url }}</span>
            <!-- What the certificate commits to is the document's hash, not its link: shown whole, always. -->
            <span v-if="'anchor' in certificate && certificate.anchor" class="t-caption g-mono approval-sheet__pool" data-test="sheet-drep-anchor-hash">{{ $t('gerovault.spend.sheet.anchorHash', { hash: certificate.anchor.dataHash }) }}</span>
            <span v-if="'refund' in certificate" class="t-body g-num approval-sheet__value" data-test="sheet-stake-refund">
              {{ $t('gerovault.spend.sheet.stake.refund', { amount: adaText(certificate.refund.lovelace) }) }}
            </span>
          </dd>
        </div>
        <!-- Votes the vault casts as a DRep (GV-93): the action by its id, and the vote. -->
        <div v-for="(vote, i) in review.votes" :key="`vote-${i}`" class="approval-sheet__row approval-sheet__row--stack" data-test="sheet-vote">
          <dt class="t-body">{{ $t(VOTE_KEYS[vote.vote]) }}</dt>
          <dd class="approval-sheet__destination">
            <span class="g-mono t-caption approval-sheet__pool">{{ vote.actionTxId }}#{{ vote.actionIndex }}</span>
            <span v-if="vote.anchor" class="t-caption approval-sheet__pool">{{ $t('gerovault.spend.sheet.rationale', { url: vote.anchor.url }) }}</span>
            <span v-if="vote.anchor" class="t-caption g-mono approval-sheet__pool" data-test="sheet-vote-anchor-hash">{{ $t('gerovault.spend.sheet.anchorHash', { hash: vote.anchor.dataHash }) }}</span>
          </dd>
        </div>
        <div v-if="review.stake.withdrawnLovelace > 0n" class="approval-sheet__row" data-test="sheet-rewards">
          <dt class="t-body">{{ $t('gerovault.spend.sheet.stake.rewards') }}</dt>
          <dd class="t-body g-num approval-sheet__value">{{ $t('gerovault.spend.ada', { amount: adaText(review.stake.withdrawnLovelace) }) }}</dd>
        </div>

        <!-- The fee has its own row only where the summary above does not show it. -->
        <div v-if="outgoing.length === 0" class="approval-sheet__row">
          <dt class="t-body">{{ $t('gerovault.spend.sheet.fee') }}</dt>
          <dd class="t-body g-num approval-sheet__value">{{ $t('gerovault.spend.ada', { amount: adaText(review.fee) }) }}</dd>
        </div>

        <!-- Change, explained: a vault pays from whole coins, and what it does not send comes straight
             back in the same transaction. Folded: it is how the payment works, not something that leaves. -->
        <div v-if="!nested || details" class="approval-sheet__row approval-sheet__row--stack" data-test="sheet-change">
          <details class="approval-sheet__coins" :open="details">
            <summary class="approval-sheet__coins-summary">
              <span class="approval-sheet__coins-head">
                <span class="t-body">{{ $t('gerovault.sheet.coins.title') }}</span>
                <span class="t-caption approval-sheet__muted">{{ $t('gerovault.sheet.coins.hint', { count: review.inputCount }) }}</span>
              </span>
              <v-icon size="20" class="approval-sheet__chevron" aria-hidden="true">mdi-chevron-down</v-icon>
            </summary>
            <p class="t-body-sm approval-sheet__muted approval-sheet__coins-text">{{ $t('gerovault.sheet.coins.explain', { count: review.inputCount }) }}</p>
            <VaultAssetLines v-if="hasChange" :value="review.change" :details="details" compact class="approval-sheet__assets" />
            <span v-else class="t-body-sm approval-sheet__muted">{{ $t('gerovault.sheet.coins.none') }}</span>
          </details>
        </div>

        <div v-if="review.invalidBefore !== null && (!nested || details)" class="approval-sheet__row" data-test="sheet-valid-from">
          <dt class="t-body">{{ $t('gerovault.spend.sheet.validFrom') }}</dt>
          <dd class="t-body approval-sheet__value">
            {{ slotText(review.invalidBefore) }}
            <span v-if="details" class="g-mono t-caption approval-sheet__detail">{{ $t('gerovault.spend.sheet.slot', { slot: review.invalidBefore }) }}</span>
          </dd>
        </div>

        <div v-if="!nested || details" class="approval-sheet__row" data-test="sheet-expires">
          <dt class="t-body">{{ $t('gerovault.spend.sheet.expires') }}</dt>
          <dd class="t-body approval-sheet__value">
            {{ expiresText }}
            <span v-if="details" class="g-mono t-caption approval-sheet__detail">{{ $t('gerovault.spend.sheet.slot', { slot: review.invalidHereafter }) }}</span>
          </dd>
        </div>
      </dl>

      <GNote v-for="warning in generalWarnings" :key="warning.code" icon="mdi-alert-outline" data-test="sheet-warning">
        {{ $t(warningKey(warning.code)) }}
      </GNote>
    </template>

    <!-- Technical layer: what the signature commits to. -->
    <dl v-if="details" class="approval-sheet__technical t-caption" data-test="sheet-details">
      <div v-if="txId">
        <dt>{{ $t('gerovault.spend.sheet.txId') }}</dt>
        <dd class="g-mono">{{ txId }}</dd>
      </div>
      <div v-if="review.status === 'ready'">
        <dt>{{ $t('gerovault.spend.sheet.inputs') }}</dt>
        <dd v-for="input in review.summary.inputs" :key="`${input.txId}#${input.index}`" class="g-mono">{{ input.txId }}#{{ input.index }}</dd>
      </div>
      <div>
        <dt>{{ $t('gerovault.spend.sheet.script') }}</dt>
        <dd class="g-mono">{{ paymentScriptHash }}</dd>
      </div>
    </dl>
  </section>
</template>

<script setup lang="ts">
import PublicMessage from '@/shared/components/PublicMessage.vue';
import { computed, ref, useId, watch } from 'vue';
import type { CertificateView } from '@/shared/gerovault/decode';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel, type VaultNetwork } from '@/shared/gerovault';
import type { ReviewOutput, SpendReview, SpendWarning } from '../review';
import { adaText, refusalKey, slotTimeMs, warningKey } from '../display';
import OperationSheetRows from '@/modules/gerovault/dust/components/OperationSheetRows.vue';
import ChunkedAddress from './ChunkedAddress.vue';
import VaultValue from './VaultValue.vue';
import VaultAssetLines from '@/modules/gerovault/assets/VaultAssetLines.vue';
import VaultValueSummary from '@/modules/gerovault/assets/VaultValueSummary.vue';
import { walletStore } from '@/stores/walletStore';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import type { RecipientHint } from '@/shared/gerovault/proposals/payloads';
import { resolveHandle } from '@/modules/gerovault/spend/recipient/recipientModel';
import { useHandleChecks, type HandleCheck } from '@/modules/gerovault/spend/recipient/useHandleChecks';
import type { SheetBookEntry } from '@/modules/gerovault/addressBook/useVaultAddressBook';

const props = withDefaults(defineProps<{
  review: SpendReview;
  network: VaultNetwork;
  paymentScriptHash: string;
  /** This wallet's own first address, raw hex: a DUST operation's collateral there is this wallet's own. */
  ownCollateralAddressHex?: string | null;
  /** The owner whose wallet gives a DUST operation's collateral, when a signature file has shown it. */
  collateralProvider?: string | null;
  /** The Details layer is on. */
  details?: boolean;
  /**
   * Inside another glass surface (the Sign proposal dialog), as the design canvas draws it there:
   * the nested material and no heading; the host shows "checked on this device" above the sheet
   * and the countdown at its foot, so the change and the validity window are Details here.
   */
  nested?: boolean;
  /** The vault's dated backup path opened at this time (ms): its backup holders can spend alone. */
  backupOpenSinceMs?: number;
  /** Handles the proposal names, by output (GV-102): hints, looked up again on this device. */
  hints?: readonly RecipientHint[];
  /** Test seam: the handle service. */
  resolver?: typeof resolveHandle;
  /**
   * The vault's shared address book (GV-33), or null where the vault has none here: then the sheet
   * says nothing about it. Names only: a native script never checks where funds go.
   */
  addressBook?: readonly SheetBookEntry[] | null;
}>(), { details: false, nested: false, backupOpenSinceMs: undefined, hints: undefined, resolver: undefined, addressBook: null, ownCollateralAddressHex: null, collateralProvider: null });

/** Signing waits while a handle points elsewhere now and its owner has not said they checked the address. */
const emit = defineEmits<{ (e: 'handles-blocked', blocked: boolean): void }>();

const txId = computed(() => props.review.txId);
const outgoing = computed<ReviewOutput[]>(() => (props.review.status === 'ready' && !props.review.operation ? props.review.outputs.filter(o => o.kind !== 'change') : []));
const hasChange = computed(() => props.review.status === 'ready' && (props.review.change.lovelace > 0n || props.review.change.tokens.length > 0));
const warnings = computed<readonly SpendWarning[]>(() => (props.review.status === 'ready' ? props.review.warnings : []));
const generalWarnings = computed(() => warnings.value.filter(w => w.output === undefined));
const warningsFor = (index: number) => warnings.value.filter(w => w.output === index);
const { t } = useTranslation();
const summaryId = useId();

/** Who a payment goes to, as the summary names it: the same label as its block below, or "this address". */
function payeeName(output: ReviewOutput): string {
  if (output.kind === 'other_vault') return vaultName(output);
  const handle = handleChecks.value.get(output.index)?.handle;
  if (handle) return handle;
  const booked = bookEntry(output);
  if (booked) return displayLabel(booked.label);
  return contactName(output) || t('gerovault.sheet.anAddress', { tail: output.address.slice(-6) });
}

/** The vault's address book entry for an external address, from this device's copy of the book. */
const bookEntry = (output: ReviewOutput): SheetBookEntry | undefined => (output.kind === 'external' ? props.addressBook?.find(e => e.address === output.address) : undefined);
const bookAuthor = (entry: SheetBookEntry): string => (entry.by ? displayLabel(entry.by) : t('gerovault.addressBook.aCoOwner'));
const bookDate = (entry: SheetBookEntry): string => new Date(entry.at).toLocaleDateString(undefined, { dateStyle: 'medium' });
/** Another address in the book has the same name (case and spacing aside): a lookalike entry. */
const bookNameTwice = (entry: SheetBookEntry): boolean => {
  const name = entry.label.trim().toLowerCase();
  return !!props.addressBook?.some(e => e.address !== entry.address && e.label.trim().toLowerCase() === name);
};

/** This device's own contact name for an external address, never one the proposer sent. */
const contactName = (output: ReviewOutput): string => {
  if (output.kind !== 'external') return '';
  const contact = Object.values((walletStore.contacts ?? {}) as Record<string, { name?: string; address?: string }>).find(c => c.address === output.address);
  return contact?.name ? displayLabel(contact.name) : '';
};
// Handles (GV-102): each looked up again here and compared with the address the output pays.
const { checks: handleChecks } = useHandleChecks(
  () => props.hints,
  () => (props.review.status === 'ready' ? props.review.outputs : []),
  () => props.network === 'mainnet',
  props.resolver ?? resolveHandle,
);
const acknowledged = ref<number[]>([]);
const blocked = computed(() => [...handleChecks.value].some(([index, row]) => row.check.state === 'changed' && !acknowledged.value.includes(index)));
watch(blocked, value => emit('handles-blocked', value), { immediate: true });
const CHECK_KEYS = {
  checking: 'gerovault.spend.sheet.handleChecking',
  matches: 'gerovault.spend.sheet.handleMatches',
  changed: 'gerovault.spend.sheet.handleElsewhere',
  unchecked: 'gerovault.spend.sheet.handleNotChecked',
} as const;
const checkKey = (check: HandleCheck) => CHECK_KEYS[check.state];
const checkTone = (check: HandleCheck) => (check.state === 'matches' ? 'success' : check.state === 'changed' ? 'warning' : 'neutral');
const tailOf = (check: HandleCheck) => (check.state === 'changed' ? check.now.slice(-6) : '');

const vaultName = (output: ReviewOutput) => (output.vault?.name !== undefined ? displayLabel(output.vault.name) : output.vault?.vaultId.slice(0, 8) ?? '');

const slotText = (slot: number): string => {
  const ms = slotTimeMs(props.network, slot);
  return ms === undefined ? String(slot) : new Date(ms).toLocaleString();
};
const expiresText = computed(() => (props.review.status === 'ready' ? slotText(props.review.invalidHereafter) : ''));

/** The sheet's line for one staking certificate of the vault. */
const STAKE_KEYS: Readonly<Record<CertificateView['kind'], string>> = {
  stake_registration: 'gerovault.spend.sheet.stake.register',
  stake_registration_delegation: 'gerovault.spend.sheet.stake.registerDelegate',
  stake_delegation: 'gerovault.spend.sheet.stake.delegate',
  stake_deregistration: 'gerovault.spend.sheet.stake.deregister',
  vote_delegation: 'gerovault.spend.sheet.stake.vote',
  vote_registration_delegation: 'gerovault.spend.sheet.stake.registerVote',
  drep_registration: 'gerovault.spend.sheet.drep.register',
  drep_retirement: 'gerovault.spend.sheet.drep.retire',
  drep_update: 'gerovault.spend.sheet.drep.update',
};
const VOTE_KEYS = { yes: 'gerovault.spend.sheet.vote.yes', no: 'gerovault.spend.sheet.vote.no', abstain: 'gerovault.spend.sheet.vote.abstain' } as const;
const stakeKey = (certificate: CertificateView): string => STAKE_KEYS[certificate.kind];
</script>

<style scoped>
.approval-sheet {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  /* The sheet's own cards have the card radius, so what it nests (the public message) does too:
     the concentric default is the smallest corner, which sat boxed between two rounder cards. */
  --g-r-in: var(--g-r-card);
}
/* The message card's text starts where the text of the cards around it starts. */
.approval-sheet :deep(.public-message) {
  padding-inline: var(--g-s-4);
}
.approval-sheet--nested {
  border-radius: var(--g-r-card);
}
.approval-sheet__title {
  margin: 0;
}
.approval-sheet__note-lead {
  margin: 0 0 var(--g-s-1);
}
.approval-sheet__reasons {
  margin: 0;
  padding-left: var(--g-s-4);
}
.approval-sheet__path {
  display: block;
  overflow-wrap: anywhere;
}
.approval-sheet__proven {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
  padding: var(--g-s-2) var(--g-s-3);
  color: var(--g-success);
  background: var(--g-success-fill);
  border: 1px solid var(--g-success-line);
  border-radius: var(--g-r-control);
}
.approval-sheet__rows {
  display: flex;
  flex-direction: column;
  margin: 0;
  border-radius: var(--g-r-control);
  overflow-wrap: anywhere;
  container-type: inline-size;
}
.approval-sheet__row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-4);
  padding: var(--g-s-3) var(--g-s-4);
}
.approval-sheet__row + .approval-sheet__row {
  border-top: 1px solid var(--g-hairline-1);
}
.approval-sheet__row--lead {
  align-items: center;
}
.approval-sheet__row--stack {
  flex-direction: column;
  align-items: stretch;
  gap: var(--g-s-2);
}
.approval-sheet__row dt {
  min-width: 0;
}
.approval-sheet__row dd {
  margin: 0;
  min-width: 0;
}
.approval-sheet__destination {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.approval-sheet__summary {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-hairline-1);
}
.approval-sheet__summary-title {
  margin: 0;
}
.approval-sheet__summary-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}
.approval-sheet__summary-line {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--g-s-3);
}
.approval-sheet__summary-line > :last-child {
  text-align: right;
}
.approval-sheet__total {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--g-s-3);
  padding-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-2);
}
.approval-sheet__total-value {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  text-align: right;
}
.approval-sheet__strong {
  color: var(--g-text-1);
}
.approval-sheet__muted {
  color: var(--g-text-3);
}
.approval-sheet__payment-number {
  display: block;
  margin-bottom: 2px;
}
.approval-sheet__coins {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.approval-sheet__coins-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  cursor: pointer;
  color: var(--g-text-1);
  list-style: none;
}
.approval-sheet__coins-summary::-webkit-details-marker {
  display: none;
}
.approval-sheet__coins-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.approval-sheet__chevron {
  color: var(--g-text-3);
  transition: transform var(--g-dur-fast) var(--g-ease);
}
.approval-sheet__coins[open] .approval-sheet__chevron {
  transform: rotate(180deg);
}
.approval-sheet__coins-text {
  margin: var(--g-s-2) 0;
}
.approval-sheet__leaves {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--g-s-2);
}
.approval-sheet__assets {
  width: 100%;
}
.approval-sheet__handle-chip {
  align-self: flex-start;
  margin-top: var(--g-s-1);
}
.approval-sheet__ack {
  display: flex;
  gap: var(--g-s-2);
  align-items: flex-start;
  color: var(--g-text-1);
  text-align: left;
}
.approval-sheet__ack input {
  width: 18px;
  height: 18px;
  margin: 2px 0 0;
  accent-color: var(--g-accent);
  flex: none;
}
.approval-sheet__pool {
  overflow-wrap: anywhere;
  text-align: right;
}
.approval-sheet__value {
  color: var(--g-text-1);
  text-align: right;
}
.approval-sheet__detail {
  display: block;
}
.approval-sheet__technical {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
}
.approval-sheet__technical dd {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--g-text-2);
}
.approval-sheet__label-source { display: block; color: var(--g-text-3); }
.approval-sheet__close-out { display: flex; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.approval-sheet__close-out-pill { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; border: 1px solid var(--g-warning-line); background: var(--g-warning-fill); color: var(--g-warning); }
/* Side-panel width: each summary line puts its label above its value, so a value never splits. */
@media (max-width: 480px) {
  .approval-sheet__summary-line,
  .approval-sheet__total {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }
  .approval-sheet__summary-line > :last-child,
  .approval-sheet__total-value {
    align-items: flex-start;
    text-align: left;
  }
@container (max-width: 420px) {
  .approval-sheet__row {
    flex-direction: column;
    align-items: stretch;
    gap: var(--g-s-1);
  }
  .approval-sheet__row dd { text-align: start; }
}
</style>
