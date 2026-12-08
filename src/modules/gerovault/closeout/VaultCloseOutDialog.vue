<template>
  <!-- Close out a native vault (GV-91, the design canvas's "Vault: close out"). -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="signing"
    :title="$t(migrate ? 'gerovault.migrate.title' : 'gerovault.closeOut.title')"
    :subtitle="vaultName"
    @close="close()"
  >
    <div class="close-out" data-test="close-out">
      <p class="t-body-sm close-out__text">{{ $t(migrate ? 'gerovault.migrate.lead' : 'gerovault.closeOut.lead') }}</p>

      <!-- A migration (GV-32) goes to a vault this wallet accepted, picked from the list: never typed. -->
      <div v-if="migrate" class="close-out__field" role="radiogroup" :aria-label="$t('gerovault.migrate.newVault')" data-test="migrate-vaults">
        <span class="t-body-sm close-out__strong">{{ $t('gerovault.migrate.newVault') }}</span>
        <button
          v-for="vault in otherVaults"
          :key="vault.vaultId"
          type="button"
          role="radio"
          :aria-checked="destinationText === vault.address"
          :disabled="signing"
          class="close-out__vault"
          :class="{ 'close-out__vault--on': destinationText === vault.address }"
          data-test="migrate-vault"
          @click="destinationText = vault.address"
        >
          <span class="close-out__radio" aria-hidden="true"></span>
          <span class="t-body close-out__strong">{{ vault.label }}</span>
        </button>
        <GNote v-if="otherVaults.length === 0" role="status" data-test="migrate-none">{{ $t('gerovault.migrate.none') }}</GNote>
        <router-link :to="{ name: GEROVAULT_CREATE_ROUTE }" class="t-body-sm" data-test="migrate-create">{{ $t('gerovault.migrate.createFirst') }}</router-link>
        <ChunkedAddress v-if="destination?.ok" :address="destination.address" class="glass-tier close-out__address" data-test="close-out-address" />
      </div>

      <!-- The destination: typed or picked, then shown in full (GV-62). -->
      <div v-else class="close-out__field">
        <v-text-field
          v-model="destinationText"
          :label="$t('gerovault.closeOut.destination')"
          variant="outlined"
          density="compact"
          hide-details="auto"
          autocomplete="off"
          spellcheck="false"
          :disabled="signing"
          :error-messages="destinationProblem ? [destinationProblem] : []"
          data-test="close-out-destination"
        />
        <div class="close-out__picks">
          <button v-if="ownAddress" type="button" class="close-out__pick" :disabled="signing" data-test="close-out-pick-wallet" @click="destinationText = ownAddress">{{ $t('gerovault.closeOut.pickWallet') }}</button>
          <button v-for="vault in otherVaults" :key="vault.vaultId" type="button" class="close-out__pick" :disabled="signing" data-test="close-out-pick-vault" @click="destinationText = vault.address">
            {{ vault.label }}
          </button>
        </div>
        <ChunkedAddress v-if="destination?.ok" :address="destination.address" class="glass-tier close-out__address" data-test="close-out-address" />
        <span class="t-caption">{{ $t('gerovault.closeOut.destinationHint') }}</span>
      </div>

      <!-- The plan: what the owners will be asked to sign, in order. -->
      <ol class="glass-tier close-out__steps" data-test="close-out-steps">
        <li class="close-out__step">
          <span class="close-out__dot" :class="sweepDot">1</span>
          <span class="close-out__step-text">
            <span class="t-body close-out__strong">{{ $t('gerovault.closeOut.step.sweep') }}</span>
            <span class="t-caption">{{ sweepHint }}</span>
          </span>
          <span class="t-body-sm g-num close-out__strong" data-test="close-out-sweep-total">{{ sweepTotal }}</span>
        </li>
        <li class="close-out__step">
          <span class="close-out__dot" :class="stakingDot">2</span>
          <span class="close-out__step-text">
            <span class="t-body close-out__strong">{{ $t('gerovault.closeOut.step.staking') }}</span>
            <span class="t-caption">{{ stakingHint }}</span>
          </span>
        </li>
      </ol>

      <GNote v-if="stage === 'sweep' && keepsForStaking || stage === 'waiting'" role="status" icon="mdi-clock-outline" data-test="close-out-waiting">
        {{ $t('gerovault.closeOut.waiting', { date: endFromText, kept: keptText }) }}
      </GNote>
      <!-- A registered DRep first: its deposit comes back only through the owners' retirement, paid from the vault. -->
      <div v-if="stage === 'retire_drep'" class="close-out__drep" data-test="close-out-drep">
        <!-- The refund is quoted only for the DRep the owners' keys name: a history candidate may be another DRep. -->
        <GNote v-if="drep?.registered && drep.keysHere" role="status" icon="mdi-account-voice">{{ $t('gerovault.closeOut.drepFirst', { amount: drepRefundText }) }}</GNote>
        <!-- A restored vault: the DRep script is the owners' DRep keys, shared again under Governance before it can be retired or ruled out. -->
        <GNote v-if="drepUnresolved" role="status" :data-test="`close-out-drep-${drepUnresolved}`">{{ $t(`gerovault.closeOut.${drepUnresolved}`) }}</GNote>
        <GButton v-else tier="primary" :disabled="!gov.signsHere.value" data-test="close-out-retire-drep" @click="retireOpen = true">{{ $t('gerovault.drep.retire') }}</GButton>
      </div>
      <template v-if="stage === 'needs_input'">
        <!-- The owners' keys first: a deposit cannot pay for a retirement this device cannot build yet. -->
        <GNote v-if="drepUnresolved" role="status" :data-test="`close-out-drep-${drepUnresolved}`">{{ $t(`gerovault.closeOut.${drepUnresolved}`) }}</GNote>
        <GNote v-else role="status" data-test="close-out-needs-input">{{ $t(drep?.registered ? 'gerovault.closeOut.needsInputDRep' : 'gerovault.closeOut.needsInput') }}</GNote>
      </template>
      <GNote v-if="stage === 'closed'" tone="success" role="status" data-test="close-out-closed">{{ $t('gerovault.closeOut.closed') }}</GNote>
      <GNote v-if="planError" tone="error" role="alert" data-test="close-out-plan-error">{{ planError }}</GNote>
      <GNote role="status" data-test="close-out-disclosure">{{ $t(migrate ? 'gerovault.migrate.disclosure' : 'gerovault.closeOut.disclosure') }}</GNote>

      <!-- Every proposal as this device decoded it, each destination in full, before anything is signed (GV-62). -->
      <section v-if="receipt && ready" class="close-out__sheets" :aria-label="$t('gerovault.closeOut.everySheet')" data-test="close-out-sheets">
        <div class="close-out__sheets-head">
          <h3 class="t-label close-out__sheets-title">{{ $t('gerovault.closeOut.everySheet') }}</h3>
          <!-- The policy, the name's bytes and the exact base units of every token: as the Spend screen offers them. -->
          <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        </div>
        <div v-for="(batch, k) in batches" :key="batch.bundle.txId" class="close-out__sheet">
          <span v-if="batches.length > 1" class="t-caption">{{ $t('gerovault.closeOut.partHeading', { k: k + 1, n: batches.length }) }}</span>
          <SpendApprovalSheet nested :address-book="addressBook" :details="detailsVisible" :review="reviews[k]" :network="ready.context.network" :payment-script-hash="ready.context.paymentScriptHash" />
        </div>
      </section>

      <div v-if="receipt" class="glass-tier close-out__receipt" data-test="close-out-receipt">
        <div class="close-out__rrow">
          <span>{{ $t('gerovault.closeOut.proposals', { n: batches.length }) }}<small>{{ $t('gerovault.payout.needs', { threshold, owners: ownerCount }) }}</small></span>
          <span class="g-num">{{ receipt.leaves }}</span>
        </div>
        <div class="close-out__rrow">
          <span>{{ $t('gerovault.closeOut.fees') }}</span>
          <span class="g-num">{{ receipt.fees }} ADA</span>
        </div>
      </div>

      <GNote v-if="progress" role="status" data-test="close-out-progress">{{ progress }}</GNote>
      <GNote v-if="receipt && !gov.signsHere.value" role="status" data-test="close-out-blocked">{{ $t('gerovault.closeOut.hardware') }}</GNote>

      <div class="close-out__foot">
        <GButton tier="secondary" :disabled="signing" data-test="close-out-cancel" @click="close()">{{ $t('common.cancel') }}</GButton>
        <GButton v-if="stage === 'waiting' && waitingFrom === undefined" tier="primary" :disabled="!destination?.ok" data-test="close-out-start" @click="startWaiting()">
          {{ $t('gerovault.closeOut.startWaiting') }}
        </GButton>
        <GButton v-else-if="stage === 'closed'" tier="destructive" data-test="close-out-remove" @click="emit('remove')">{{ $t('gerovault.remove.confirm') }}</GButton>
      </div>
      <VaultSignPanel
        v-if="receipt && gov.signsHere.value"
        :support="gov.support.value"
        :busy="signing"
        :error="signError"
        :password-too="gov.passwordToo.value"
        @sign="(password: string, bytes?: Uint8Array) => proposeAll(password, bytes)"
      />
    </div>
    <VaultDRepRetireDialog
      v-if="retireOpen"
      :is-open="retireOpen"
      :spend="spend"
      :refund-lovelace="drepRefund"
      @close="retireClosed()"
    />
  </BaseDialog>
</template>

<script setup lang="ts">
/**
 * Closing out a native vault (GV-91). A native script cannot be retired on chain, so this empties
 * the vault into one address and ends its staking, in ordinary proposals the owners sign:
 * - "withdraw everything" batches (`sweep.ts`), each reviewed on this device and shown in full;
 * - while the stake is registered, one UTxO stays to pay the proposal that ends staking, offered
 *   once the waiting period is over (`closeOutModel.ts`): rewards withdrawn, deposit refunded, that
 *   UTxO swept, all to the same address.
 * What this device remembers (`VaultRecord.closeOut`): the destination, when the close-out
 * started, and when the vault was first seen closed (a later deposit is then a new one).
 */
import { computed, ref, shallowRef, watch } from 'vue';
import { useVaultAddressBook } from '@/modules/gerovault/addressBook/useVaultAddressBook';
import debounce from 'lodash/debounce';
import { useRouter } from 'vue-router';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { MAX_MEMO_CHARS } from '@/shared/gerovault/proposals/constants';
import { walletStore } from '@/stores/walletStore';
import { vaultStore as defaultVaultStore } from '@/db/vaultStore';
import type { VaultChainReader, VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { useVaultGovProposal, type GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';
import VaultDRepRetireDialog from '@/modules/gerovault/governance/VaultDRepRetireDialog.vue';
import { drepDepositOf, vaultDRepStatusOf } from '@/modules/gerovault/governance/drepModel';
import { koiosDRepSource, type DRepSource } from '@/modules/gerovault/governance/vaultDRepSource';
import { historyDRepVault, vaultDRepFromHistory } from '@/modules/gerovault/governance/drepFromHistory';
import { vaultRewardAccount } from '@/modules/gerovault/spend/buildStake';
import { utxoTotal, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import ChunkedAddress from '@/modules/gerovault/spend/components/ChunkedAddress.vue';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import { adaText } from '@/modules/gerovault/spend/display';
import { knownVaultsOf, reviewBundle, type KnownVault, type SpendReview } from '@/modules/gerovault/spend/review';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { readVaultStakeAccount, walletStakeAccountSource, type StakeAccountSource, type VaultStakeAccount } from '@/modules/gerovault/staking/vaultStakeAccount';
import { closeOutStage, endStakingFrom, type CloseOutFacts, type CloseOutStage } from './closeOutModel';
import { readCloseOutDestination } from './destination';
import { KEEP_FOR_STAKING_LOVELACE, planSweep, keptForStaking, type SweepBatch } from './sweep';
import { depositBlockMessage } from '@/modules/gerovault/detail/useDepositGuard';
import { ownLedgerCanSign, unsignableBuildKey } from '@/modules/gerovault/ledger/proposerCheck';
import { useVaultSpendCap } from '@/modules/gerovault/release/vaultSpendCap';

defineOptions({ name: 'VaultCloseOutDialog' });

const props = defineProps<{
  isOpen: boolean;
  vaultId: string;
  /** A test passes its own; otherwise the vault's spend context is loaded here. */
  spend?: GovProposalSpend & { reload?: () => Promise<void> };
  accountSource?: StakeAccountSource;
  /** A test passes its own; otherwise the vault's DRep record from Koios. */
  drepSource?: DRepSource;
  store?: VaultStore;
  now?: () => number;
  /** `migrate`: move everything to another vault this wallet accepted (GV-32). */
  mode?: 'closeOut' | 'migrate';
  /** A migration's vault picked in advance (a renewal, GV-70): still one of the accepted vaults, or nothing. */
  preferVaultId?: string;
  /**
   * A change of owners (GV-110) whose new vault another wallet on this device holds ("Replace my
   * key"): accepted there, so a destination here too, and held to its release cap like this wallet's.
   */
  successorElsewhere?: VaultRecord;
  /** The wallet on this device that holds `successorElsewhere`: its funding gate is answered for that wallet. */
  successorElsewhereWalletId?: number;
}>();
const emit = defineEmits<{ close: []; remove: []; changed: [] }>();

const router = useRouter();
const { t } = useTranslation();
const proposals = useProposalClient();
const store = props.store ?? defaultVaultStore;
const now = (): number => (props.now ?? Date.now)();
const spend = props.spend ?? useVaultSpend(computed(() => props.vaultId));
const gov = useVaultGovProposal(spend);
const ready = computed(() => (spend.load.value.status === 'ready' ? spend.load.value : null));
/** The vault's shared address book (GV-33): names on the sheet, and a warning for a new destination. */
const addressBook = useVaultAddressBook(spend.walletId, computed(() => ready.value?.context ?? null));
const record = computed(() => ready.value?.record ?? null);
const threshold = computed(() => ready.value?.context.threshold ?? 0);
const ownerCount = computed(() => ready.value?.context.owners.length ?? 0);
const vaultName = computed(() => (record.value?.name ? displayLabel(record.value.name) : t('gerovault.vault.title')));
const startedAt = computed(() => record.value?.closeOut?.startedAt);
const migrate = computed(() => props.mode === 'migrate');
/**
 * When the chain shows the vault emptied: the block time of the transaction that left the one kept
 * UTxO. Every owner's device reads it, the proposer's or not (seen on preprod: a co-owner, with no
 * close-out of its own on record, counted the wait from whenever it opened this dialog).
 */
const emptiedAt = ref<number | undefined>(undefined);
/** The waiting period counts from the later of the two: rewards trail from when the stake left the vault. */
const waitingFrom = computed(() => {
  const started = startedAt.value;
  const emptied = emptiedAt.value;
  if (started === undefined) return emptied;
  return emptied === undefined ? started : Math.max(started, emptied);
});

const destinationText = ref('');
const utxos = shallowRef<Cardano.Utxo[]>([]);
const account = shallowRef<VaultStakeAccount | null>(null);
const readState = ref<'loading' | 'ready' | 'error'>('loading');
const batches = shallowRef<readonly SweepBatch[]>([]);
const reviews = shallowRef<readonly SpendReview[]>([]);
const planError = ref<string | null>(null);
// The release cap (GV-37) of the vault a close-out or a migration pays into, when it is one of this wallet's.
const spendCap = useVaultSpendCap();
/**
 * The reviews the release cap passed, the very array: nothing is offered to sign until the cap has
 * answered for these transactions, and an edit drops it at once.
 */
const capCleared = shallowRef<readonly SpendReview[] | null>(null);
/** Batches already proposed, by transaction id: a retry after a failure goes on from the first one left. */
const proposedByTx = new Map<string, string>();
/** Which run of the plan may publish: every edit and every new run moves it on. */
let planGeneration = 0;
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.spend');
/**
 * The vault's DRep registration as the chain has it; null for a vault that never registered one.
 * `unchecked`: no DRep script here and a history longer than was read, so this device cannot say.
 */
/**
 * The vault as a DRep: `keysHere` when this device holds its DRep script (every owner's DRep key),
 * which retiring needs. Without it, `provisional` (a registration the owners signed, maybe another
 * DRep's) or `unchecked` (a history longer than was read) leave the answer open.
 */
interface CloseOutDRep { registered: boolean; depositLovelace: bigint | null; keysHere: boolean; provisional?: boolean; unchecked?: boolean }
const drep = shallowRef<CloseOutDRep | null>(null);
/** The note key while this device cannot tell which DRep is the vault's; null once it can. */
const drepUnresolved = computed<'drepUnchecked' | 'drepKeysFirst' | 'drepKeysCheck' | null>(() => {
  const d = drep.value;
  if (!d || d.keysHere) return null;
  if (d.unchecked) return 'drepUnchecked';
  return d.registered ? 'drepKeysFirst' : 'drepKeysCheck';
});
const retireOpen = ref(false);
const signing = ref(false);
const signError = ref<string | null>(null);
const progress = ref('');

const ownAddress = computed(() => {
  const address = (walletStore.loggedWallet as { baseAddress?: unknown } | null | undefined)?.baseAddress;
  return typeof address === 'string' ? address : '';
});
/** The vaults a migration may move to: this wallet's accepted vaults, and a successor held by another wallet here. */
const knownVaults = computed<readonly KnownVault[]>(() => {
  const current = ready.value;
  if (!current) return [];
  const extra = props.successorElsewhere;
  if (!migrate.value || !extra || extra.status !== 'accepted' || extra.network !== current.record.network || extra.vaultId === current.record.vaultId) return current.knownVaults;
  if (current.knownVaults.some(v => v.vaultId === extra.vaultId)) return current.knownVaults;
  return [...current.knownVaults, ...knownVaultsOf([extra], current.record.vaultId)];
});
const otherVaults = computed(() => knownVaults.value.map(v => ({
  vaultId: v.vaultId,
  label: v.name ? displayLabel(v.name) : t('gerovault.closeOut.pickVault'),
  address: Cardano.Address.fromBytes(HexBlob(v.baseAddressHex)).toBech32(),
})));
// A renewal opens with its new vault picked, once the accepted vaults are read; the user can change it.
watch(otherVaults, vaults => {
  if (!migrate.value || !props.preferVaultId || destinationText.value) return;
  const preferred = vaults.find(v => v.vaultId === props.preferVaultId);
  if (preferred) destinationText.value = preferred.address;
}, { immediate: true });
const destination = computed(() => {
  const current = ready.value;
  if (!current || !destinationText.value.trim()) return null;
  return readCloseOutDestination(destinationText.value, current.context, knownVaults.value);
});
const destinationProblem = computed(() => (destination.value && destination.value.ok === false ? t(`gerovault.closeOut.problem.${destination.value.problem}`) : ''));
/** The name of the vault a migration moves to, for the note: plain, since every reader shows a note through `displayLabel`. */
const targetMemoName = computed(() => {
  const dest = destination.value;
  return dest?.ok && dest.vault ? dest.vault.name ?? t('gerovault.closeOut.pickVault') : '';
});

const stage = computed<CloseOutStage | null>(() => {
  const current = ready.value;
  if (!current || readState.value !== 'ready' || !account.value) return null;
  const facts: CloseOutFacts = {
    network: current.context.network,
    utxoCount: utxos.value.length,
    onlyKept: utxos.value.length === 1 && keptForStaking(utxos.value) !== undefined,
    stakeRegistered: account.value.registered,
    ...(waitingFrom.value !== undefined ? { startedAt: waitingFrom.value } : {}),
    // An unresolved DRep holds the close-out as a registered one does: never swept past, never Closed.
    ...(drep.value?.registered || drepUnresolved.value ? { drepRegistered: true } : {}),
    now: now(),
  };
  return closeOutStage(facts);
});
/** What retiring the DRep refunds: the deposit its registration paid, as the chain's record says. */
const drepRefund = computed(() => drep.value?.depositLovelace ?? drepDepositOf(spend.protocolParameters.value));
const drepRefundText = computed(() => adaText(drepRefund.value));
const keepsForStaking = computed(() => !!account.value?.registered);
const kept = computed(() => (keepsForStaking.value && stage.value !== 'end_staking' ? keptForStaking(utxos.value) : undefined));
const keptText = computed(() => adaText(kept.value ? BigInt(kept.value[1].value.coins) : KEEP_FOR_STAKING_LOVELACE));
const endFromText = computed(() => {
  const current = ready.value;
  if (!current) return '';
  const from = endStakingFrom(waitingFrom.value ?? now(), current.context.network);
  return new Date(from).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
});

const sweepable = computed(() => utxos.value.filter(u => !kept.value || u !== kept.value));
const sweepTotal = computed(() => {
  const total = utxoTotal(sweepable.value);
  if (sweepable.value.length === 0) return '—';
  return total.assets.size > 0 ? t('gerovault.remove.balanceTokens', { ada: adaText(total.lovelace), n: total.assets.size }) : `${adaText(total.lovelace)} ADA`;
});
const sweepHint = computed(() => {
  if (readState.value === 'loading') return t('gerovault.closeOut.reading');
  if (readState.value === 'error') return t('gerovault.closeOut.readFailed');
  if (stage.value === 'sweep' || stage.value === 'end_staking') return t('gerovault.closeOut.step.sweepHint', { n: batches.value.length || 1, utxos: sweepable.value.length });
  if (stage.value === 'waiting') return t('gerovault.closeOut.step.sweepKept');
  return t('gerovault.closeOut.step.sweepDone');
});
const stakingHint = computed(() => {
  if (!account.value) return '';
  if (!account.value.registered) return t('gerovault.closeOut.step.stakingNone');
  return t('gerovault.closeOut.step.stakingHint');
});
const sweepDot = computed(() => (stage.value === 'sweep' ? 'close-out__dot--on' : stage.value && stage.value !== 'end_staking' ? 'close-out__dot--done' : stage.value === 'end_staking' ? 'close-out__dot--on' : ''));
const stakingDot = computed(() => (stage.value === 'end_staking' ? 'close-out__dot--on' : account.value && !account.value.registered ? 'close-out__dot--done' : ''));

/** What the vault holds and whether it stakes, read when the dialog opens. */
/** The block time (ms) of the transaction that made the vault's only, kept UTxO; undefined when it is not that case or not known. */
async function emptiedTime(reader: VaultChainReader, address: string, held: readonly Cardano.Utxo[], registered: boolean): Promise<number | undefined> {
  if (!registered || held.length !== 1 || !keptForStaking(held)) return undefined;
  try {
    const tx = String(held[0][0].txId).toLowerCase();
    const entry = (await reader.history(address, { page: 1, pageSize: 20 })).find(e => e.txHash.toLowerCase() === tx);
    return entry?.blockTime ? entry.blockTime * 1000 : undefined;
  } catch {
    return undefined;
  }
}

async function readVault(): Promise<void> {
  const current = ready.value;
  if (!current) return;
  readState.value = 'loading';
  try {
    const source = props.accountSource ?? walletStakeAccountSource(spend.wallet.value as { chain: string; network: string });
    const [rows, stake] = await Promise.all([
      current.reader.utxos(current.context.baseAddress),
      readVaultStakeAccount(vaultRewardAccount(current.context), source),
    ]);
    utxos.value = vaultUtxos(rows, current.context);
    account.value = stake;
    drep.value = await readDRep(current.context, current.reader);
    emptiedAt.value = await emptiedTime(current.reader, current.context.baseAddress, utxos.value, stake.registered);
    readState.value = 'ready';
  } catch {
    readState.value = 'error';
  }
}

/**
 * The vault's DRep record, or null for a vault that never registered one. Read before anything is
 * swept; a record that cannot be read fails the whole read (a sweep could otherwise spend the fee
 * of the retirement that refunds the deposit). Without a DRep script on this device (a restored
 * vault: recovery packages carry no DRep keys) the registration is looked for in the vault's history.
 * What it finds is only a candidate (the owners may have co-signed another DRep's registration), so
 * it is `provisional` whatever the chain says of it: the close-out waits for the owners' DRep keys,
 * whose script names the vault's DRep, and retiring needs that script anyway.
 */
async function readDRep(context: VaultSpendContext, reader: VaultChainReader): Promise<CloseOutDRep | null> {
  let drepId = context.drep?.drepId;
  if (!drepId) {
    const found = await vaultDRepFromHistory(reader, context.baseAddress, historyDRepVault(context));
    if (found.kind === 'none') return null;
    if (found.kind === 'unchecked') return { registered: false, depositLovelace: null, keysHere: false, unchecked: true };
    drepId = found.drepId;
  }
  const network = (spend.wallet.value as { network?: string } | null)?.network ?? '';
  const status = vaultDRepStatusOf(await (props.drepSource ?? koiosDRepSource(network))(drepId));
  return { registered: status.registered, depositLovelace: status.depositLovelace, keysHere: !!context.drep, ...(context.drep ? {} : { provisional: true }) };
}
function retireClosed(): void {
  retireOpen.value = false;
  void readVault();
}
async function plan(): Promise<void> {
  const mine = ++planGeneration;
  const stale = (): boolean => mine !== planGeneration;
  const current = ready.value;
  batches.value = [];
  reviews.value = [];
  capCleared.value = null;
  planError.value = null;
  const dest = destination.value;
  if (!current || !dest?.ok || !account.value || (stage.value !== 'sweep' && stage.value !== 'end_staking')) return;
  if (migrate.value && dest.kind !== 'other_vault') return;
  const params = spend.protocolParameters.value as Parameters<typeof planSweep>[0]['protocolParameters'] & { stakeKeyDeposit?: number | string } | null;
  const slot = spend.currentSlot.value;
  if (!params || slot === null) {
    planError.value = t('gerovault.payout.notSynced');
    return;
  }
  const result = await planSweep({
    context: current.context,
    utxos: utxos.value,
    destination: dest.address,
    protocolParameters: params,
    currentSlot: slot,
    txCbor: current.reader.txCbor,
    keepForStaking: stage.value === 'sweep' && account.value.registered,
    ...(stage.value === 'end_staking'
      ? { endStaking: { depositLovelace: BigInt(params.stakeKeyDeposit ?? 0), rewardsLovelace: account.value.rewardsLovelace } }
      : {}),
  });
  if (stale() || destination.value !== dest) return;
  if (result.ok === false) {
    planError.value = t('gerovault.closeOut.planFailed');
    return;
  }
  if (!(await ownLedgerCanSign(spend.wallet.value as Parameters<typeof ownLedgerCanSign>[0], current.context, result.batches.map(b => b.bundle)))) {
    if (!stale() && destination.value === dest) planError.value = t(unsignableBuildKey(spend.wallet.value as Parameters<typeof unsignableBuildKey>[0]));
    return;
  }
  const reviewed = await Promise.all(result.batches.map(b => reviewBundle(b.bundle, current.context, { currentSlot: slot, knownVaults: knownVaults.value })));
  if (stale() || destination.value !== dest) return;
  batches.value = result.batches;
  reviews.value = reviewed;
  if (reviews.value.some(r => r.status !== 'ready')) {
    planError.value = t('gerovault.payout.refused');
    return;
  }
  // Every batch pays the one destination: the cap is read over all of them together.
  const planned = reviews.value;
  const capped = await spendCap.check(current.record, planned, props.successorElsewhere && migrate.value ? [props.successorElsewhere] : [], props.successorElsewhereWalletId);
  if (stale() || destination.value !== dest || reviews.value !== planned) return;
  if (capped) planError.value = depositBlockMessage(capped, t);
  else capCleared.value = planned;
}
const planSoon = debounce(() => { void plan(); }, 300);
watch([destination, stage], () => {
  signError.value = null;
  // What is on screen is no longer what was built: nothing stays signable until it is built again,
  // and a plan still running for the earlier destination publishes nothing.
  planGeneration++;
  batches.value = [];
  reviews.value = [];
  capCleared.value = null;
  planSoon();
});

const receipt = computed(() => {
  const rs = reviews.value;
  if (batches.value.length === 0 || rs.length !== batches.value.length || rs.some(r => r.status !== 'ready') || planError.value || capCleared.value !== rs) return null;
  let fees = 0n;
  let leaves = 0n;
  for (const r of rs) {
    if (r.status !== 'ready') continue;
    fees += r.fee;
    leaves += r.leaves.lovelace;
  }
  return { fees: adaText(fees), leaves: `${adaText(leaves)} ADA` };
});

/**
 * Remembers the destination, when the close-out started (the first time), the vault a migration
 * moves to, and the transactions proposed for it (kept across runs to the same destination).
 */
async function remember(txIds: readonly string[] = [], signed?: typeof destination.value): Promise<void> {
  const current = ready.value;
  const id = spend.walletId.value;
  // A proposal's own destination, the one its transactions pay, never what the field says since.
  const dest = signed ?? destination.value;
  if (!current || id === null || !dest?.ok) return;
  const previous = current.record.closeOut;
  const earlier = previous?.destination === dest.address ? previous.batchTxIds ?? [] : [];
  const batchTxIds = [...new Set([...earlier, ...txIds])].slice(-64);
  await store.update(id, current.context.vaultId, {
    closeOut: {
      destination: dest.address,
      startedAt: startedAt.value ?? now(),
      ...(migrate.value && dest.vault ? { toVaultId: dest.vault.vaultId } : {}),
      ...(batchTxIds.length > 0 ? { batchTxIds } : {}),
    },
  });
  emit('changed');
}

async function startWaiting(): Promise<void> {
  await remember();
  await spend.reload?.();
}

/** Each batch, reviewed again in the composable, signed with the same password, and proposed in order. */
async function proposeAll(password: string, rootKeyBytes?: Uint8Array): Promise<void> {
  const current = ready.value;
  const id = spend.walletId.value;
  // What is on screen, frozen for this signature: the batches the cap passed and their destination.
  const all = batches.value;
  const frozen = reviews.value;
  const dest = destination.value;
  if (!current || id === null || signing.value || all.length === 0 || !dest?.ok || capCleared.value !== frozen || frozen.length !== all.length) {
    rootKeyBytes?.fill(0);
    return;
  }
  signing.value = true;
  signError.value = null;
  const proposed: string[] = [];
  try {
    if (all.length > 1) {
      const { room } = await proposals.sync(id, current.context.vaultId);
      if (!room.available) {
        signError.value = t('gerovault.closeOut.noRoom');
        return;
      }
    }
    for (let i = 0; i < all.length; i++) {
      progress.value = all.length > 1 ? t('gerovault.payout.progress', { done: i, total: all.length }) : '';
      const txId = all[i].bundle.txId;
      // Proposed by an earlier attempt: the co-owners already have it, and a second request is never sent.
      const earlier = proposedByTx.get(txId);
      if (earlier) {
        proposed.push(earlier);
        continue;
      }
      // Each sheet was reviewed for exactly this transaction, to this destination.
      if (batches.value !== all || destination.value !== dest || frozen[i]?.txId !== txId) {
        signError.value = t('gerovault.payout.changed');
        return;
      }
      const memo = migrate.value
        ? (all.length > 1 ? t('gerovault.migrate.memoPart', { name: targetMemoName.value, k: i + 1, n: all.length }) : t('gerovault.migrate.memo', { name: targetMemoName.value }))
        : all[i].endsStaking
          ? t('gerovault.closeOut.memoStaking')
          : all.length > 1 ? t('gerovault.closeOut.memoPart', { k: i + 1, n: all.length }) : t('gerovault.closeOut.memo');
      if (!(await gov.prepareBundle(all[i].bundle, memo.slice(0, MAX_MEMO_CHARS)))) {
        signError.value = gov.error.value;
        return;
      }
      const copy = rootKeyBytes ? Uint8Array.from(rootKeyBytes) : undefined;
      const detail = await gov.signAndPropose(password, copy);
      if (!detail) {
        signError.value = gov.error.value;
        return;
      }
      proposedByTx.set(txId, detail.proposalId);
      proposed.push(detail.proposalId);
      await remember(all.slice(0, proposed.length).map(b => b.bundle.txId), dest);
    }
    progress.value = '';
    const vaultId = current.context.vaultId;
    if (proposed.length === 1) await router.push({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId, proposalId: proposed[0] } });
    else await router.push({ name: GEROVAULT_TAB_ROUTES.proposals, params: { vaultId } });
    reset();
    emit('close');
  } finally {
    rootKeyBytes?.fill(0);
    signing.value = false;
    if (proposed.length > 0 && proposed.length < all.length) {
      signError.value = `${signError.value ?? ''} ${t('gerovault.payout.partial', { done: proposed.length, total: all.length })}`.trim();
    }
  }
}

// The first time this device sees the vault closed, it remembers when: a deposit after that is a
// new one, which the vault page and the bell then offer to sweep.
watch(stage, async next => {
  const current = ready.value;
  const id = spend.walletId.value;
  const closeOut = current?.record.closeOut;
  if (next !== 'closed' || !current || id === null || !closeOut || closeOut.closedAt !== undefined) return;
  await store.update(id, current.context.vaultId, { closeOut: { ...closeOut, closedAt: now() } }).catch(() => undefined);
  emit('changed');
});

function reset(): void {
  batches.value = [];
  reviews.value = [];
  capCleared.value = null;
  proposedByTx.clear();
  planError.value = null;
  signError.value = null;
  progress.value = '';
  gov.reset();
}

watch([() => props.isOpen, ready], ([open, current]) => {
  if (!open || !current) return;
  destinationText.value = current.record.closeOut?.destination ?? destinationText.value;
  void readVault();
}, { immediate: true });

function close(): void {
  if (signing.value) return;
  reset();
  emit('close');
}
</script>

<style scoped lang="scss">
.close-out { display: flex; flex-direction: column; gap: var(--g-s-4); }
.close-out__text { margin: 0; color: var(--g-text-2); }
.close-out__field { display: flex; flex-direction: column; gap: var(--g-s-2); }
.close-out__picks { display: flex; flex-wrap: wrap; gap: var(--g-s-2); }
.close-out__pick { height: 30px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); border: 1px solid var(--g-hairline-2); background: var(--g-raised); color: var(--g-text-1); font-size: 13px; cursor: pointer; }
.close-out__pick:hover { border-color: var(--g-hairline-3); }
.close-out__address { padding: var(--g-s-3) var(--g-s-4); }
.close-out__vault { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--g-s-3); align-items: center; padding: var(--g-s-3) var(--g-s-4); border-radius: var(--g-r-control); border: 1px solid var(--g-hairline-2); background: transparent; text-align: left; cursor: pointer; }
.close-out__vault--on { border-color: var(--g-accent); }
.close-out__radio { width: 16px; height: 16px; border-radius: 50%; border: 1px solid var(--g-hairline-3); }
.close-out__vault--on .close-out__radio { border: 5px solid var(--g-accent); }
.close-out__steps { margin: 0; padding: var(--g-s-1) 0; list-style: none; display: flex; flex-direction: column; }
.close-out__step { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: var(--g-s-3); align-items: start; padding: var(--g-s-3) var(--g-s-4); border-bottom: 1px solid var(--g-hairline-1); }
.close-out__step:last-child { border-bottom: 0; }
.close-out__step-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.close-out__strong { color: var(--g-text-1); }
.close-out__dot { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); }
.close-out__dot--on { border-color: var(--g-accent); color: var(--g-accent); }
.close-out__dot--done { border-color: var(--g-success-line); color: var(--g-success); background: var(--g-success-fill); }
.close-out__sheets { display: flex; flex-direction: column; gap: var(--g-s-3); }
.close-out__sheets-head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); }
.close-out__sheets-title { margin: 0; }
.close-out__drep { display: flex; flex-direction: column; align-items: flex-start; gap: var(--g-s-2); }
.close-out__sheet { display: flex; flex-direction: column; gap: var(--g-s-2); }
.close-out__receipt { display: flex; flex-direction: column; padding: var(--g-s-2) var(--g-s-4); }
.close-out__rrow { display: flex; justify-content: space-between; align-items: baseline; gap: var(--g-s-4); padding: var(--g-s-2) 0; color: var(--g-text-1); }
.close-out__rrow small { display: block; color: var(--g-text-3); font-size: 12px; }
.close-out__foot { display: flex; justify-content: flex-end; gap: var(--g-s-3); flex-wrap: wrap; }
</style>
