<template>
  <!-- Pay contributors (GV-94, the design canvas's "Vault as a DAO treasury: batch payout"). -->
  <BaseDialog
    :is-open="isOpen"
    size="md"
    :min-height="0"
    :persistent="signing"
    :title="$t('gerovault.payout.title')"
    :subtitle="$t('gerovault.payout.subtitle', { vault: vaultName, threshold, owners: ownerCount })"
    @close="close()"
  >
    <div class="payout" data-test="payout">
      <p class="t-body-sm payout__text">{{ $t('gerovault.payout.intro') }}</p>

      <div class="payout__field">
        <div class="payout__row">
          <label class="t-body-sm payout__strong" for="payout-list">{{ $t('gerovault.payout.list') }}</label>
          <input ref="fileInput" type="file" accept=".csv,.txt,text/csv,text/plain" class="payout__file" data-test="payout-file" @change="importFile($event)">
          <GButton tier="tertiary" compact :disabled="signing" data-test="payout-import" @click="fileInput?.click()">{{ $t('gerovault.payout.import') }}</GButton>
        </div>
        <v-textarea
          id="payout-list"
          v-model="text"
          class="payout__paste"
          variant="outlined"
          density="compact"
          rows="5"
          auto-grow
          hide-details
          :disabled="signing"
          :placeholder="$t('gerovault.payout.placeholder')"
          data-test="payout-list"
        />
        <span class="t-caption">{{ $t('gerovault.payout.format') }}</span>
      </div>

      <PublicMessageField v-model="publicMessage" vault :disabled="signing" />
      <p v-if="publicMessage.trim()" class="t-caption payout__text">{{ $t('publicMessage.batch') }}</p>

      <!-- What blocks the list, before anything is built. -->
      <GNote v-if="firstProblem" role="alert" data-test="payout-problem">
        <i18n-t keypath="gerovault.payout.rowProblem">
          <template #row><strong>{{ $t('gerovault.payout.rowCant', { line: firstProblem.line }) }}</strong></template>
          <template #problem>{{ problemText(firstProblem) }}</template>
        </i18n-t>
        <template v-if="list && list.problems.length > 1"> {{ $t('gerovault.payout.moreProblems', { n: list.problems.length - 1 }) }}</template>
        {{ $t('gerovault.payout.fixFirst') }}
      </GNote>
      <GNote v-else-if="shortfallText" role="alert" data-test="payout-shortfall">{{ shortfallText }}</GNote>
      <GNote v-else-if="splitError" tone="error" role="alert" data-test="payout-split-error">{{ splitError }}</GNote>
      <GNote v-if="list && list.truncated" role="status">{{ $t('gerovault.payout.truncated', { max: MAX_PAYOUT_ROWS }) }}</GNote>

      <!-- The rows to fix, as typed: never built, never signed. -->
      <div v-if="tableRows.length > 0" class="glass-tier payout__table-wrap">
        <table class="payout__table" data-test="payout-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">{{ $t('gerovault.payout.to') }}</th>
              <th scope="col" class="payout__num">ADA</th>
              <th scope="col">{{ $t('gerovault.payout.tokens') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in tableRows" :key="row.line" :class="{ 'payout__bad': row.bad }">
              <td>{{ row.line }}</td>
              <td class="g-mono payout__mono">{{ row.to }}</td>
              <td class="payout__num g-num">{{ row.ada }}</td>
              <td :class="{ 'payout__bad-text': row.bad }">{{ row.tokens }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- The receipt: what the list pays, how it is split, and what leaves the vault. -->
      <div v-if="receipt" class="glass-tier payout__receipt" data-test="payout-receipt">
        <div class="payout__rrow">
          <span class="payout__rk">{{ $t('gerovault.payout.payments', { n: receipt.payments }) }}<small>{{ $t('gerovault.payout.checked', { ok: receipt.payments, bad: list?.problems.length ?? 0 }) }}</small></span>
          <span class="payout__rv g-num">{{ receipt.totals }}</span>
        </div>
        <div class="payout__rrow">
          <span class="payout__rk">
            {{ $t(receipt.parts === 1 ? 'gerovault.payout.oneProposal' : 'gerovault.payout.split', { n: receipt.parts }) }}
            <small v-if="receipt.parts > 1">{{ $t('gerovault.payout.splitWhy', { ranges: receipt.ranges }) }}</small>
          </span>
          <span class="payout__rv">{{ $t('gerovault.payout.signatures', { n: receipt.parts, threshold }) }}</span>
        </div>
        <div class="payout__rrow">
          <span class="payout__rk">{{ $t('gerovault.payout.fees') }}</span>
          <span class="payout__rv g-num">{{ receipt.fees }} ADA</span>
        </div>
        <div class="payout__rrow payout__rrow--total">
          <span class="payout__rk">{{ $t('gerovault.spend.sheet.leaves') }}</span>
          <span class="payout__rv g-num" data-test="payout-leaves">{{ receipt.leaves }}</span>
        </div>
      </div>
      <div v-else-if="splitting" class="payout__loading" aria-busy="true"><div class="g-skeleton payout__skeleton" /></div>

      <!-- Every payment as this device decoded it, each destination in full, before anything is signed (GV-62). -->
      <section v-if="receipt && ready" class="payout__sheets" :aria-label="$t('gerovault.payout.everyPayment')" data-test="payout-sheets">
        <div class="payout__sheets-head">
          <h3 class="t-label payout__sheets-title">{{ $t('gerovault.payout.everyPayment') }}</h3>
          <!-- The policy, the name's bytes and the exact base units of every token: as the Spend screen offers them. -->
          <DetailsToggle v-model="detailsOn" :peeking="peeking" />
        </div>
        <div v-for="(part, k) in parts" :key="part.bundle.txId" class="payout__sheet">
          <span v-if="parts.length > 1" class="t-caption">{{ $t('gerovault.payout.partHeading', { k: k + 1, n: parts.length, range: `${part.rows[0].line}–${part.rows[part.rows.length - 1].line}` }) }}</span>
          <SpendApprovalSheet nested :address-book="addressBook" :details="detailsVisible" :review="reviews[k]" :network="ready.context.network" :payment-script-hash="ready.context.paymentScriptHash" />
        </div>
      </section>

      <v-text-field
        v-model="memo"
        :label="$t('gerovault.payout.memo')"
        :hint="$t('gerovault.payout.memoHint')"
        persistent-hint
        variant="outlined"
        density="compact"
        :maxlength="MAX_MEMO_CHARS - 16"
        :disabled="signing"
        data-test="payout-memo"
      />

      <GNote v-if="progress" role="status" data-test="payout-progress">{{ progress }}</GNote>
      <GNote v-if="blockReason" role="status" data-test="payout-blocked">{{ blockReason }}</GNote>

      <div class="payout__foot">
        <span class="t-caption">{{ $t('gerovault.payout.needs', { threshold, owners: ownerCount }) }}</span>
        <GButton tier="secondary" :disabled="signing" data-test="payout-cancel" @click="close()">{{ $t('common.cancel') }}</GButton>
      </div>
      <VaultSignPanel
        v-if="receipt && !blockReason && gov.signsHere.value"
        :support="gov.support.value"
        :busy="signing"
        :error="signError"
        :password-too="gov.passwordToo.value"
        @sign="(password: string, bytes?: Uint8Array) => proposeAll(password, bytes)"
      />
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import PublicMessageField from '@/shared/components/PublicMessageField.vue';
/**
 * A batch payout from the vault (GV-94): a pasted or imported list, every row checked
 * (`payoutList.ts`), split into as few proposals as fit (`payoutSplit.ts`, each spending its own
 * UTxOs), each reviewed on this device, and all of them signed by this owner with one password and
 * proposed to the co-owners. Nothing is built while a row is wrong, and nothing is sent before the
 * owner signs. The note goes to the co-owners with each proposal; it is not put on chain.
 */
import { computed, ref, shallowRef, watch } from 'vue';
import { useVaultAddressBook } from '@/modules/gerovault/addressBook/useVaultAddressBook';
import debounce from 'lodash/debounce';
import { useRouter } from 'vue-router';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { MAX_MEMO_CHARS } from '@/shared/gerovault/proposals/constants';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { utxoTotal, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { adaText, tokenName } from '@/modules/gerovault/spend/display';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import { reviewBundle } from '@/modules/gerovault/spend/review';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import { useVaultGovProposal, type GovProposalSpend } from '@/modules/gerovault/governance/useVaultGovProposal';
import type { Cardano } from '@cardano-sdk/core';
import { MAX_PAYOUT_ROWS, parsePayoutList, type PayoutList, type PayoutRowProblem } from './payoutList';
import { splitPayout, type PayoutPart } from './payoutSplit';
import { depositBlockMessage } from '@/modules/gerovault/detail/useDepositGuard';
import { ownLedgerCanSign, unsignableBuildKey } from '@/modules/gerovault/ledger/proposerCheck';
import { useVaultSpendCap } from '@/modules/gerovault/release/vaultSpendCap';

defineOptions({ name: 'VaultPayoutDialog' });

const props = defineProps<{
  isOpen: boolean;
  spend: GovProposalSpend;
  vaultName: string;
}>();
const emit = defineEmits<{ close: [] }>();

const router = useRouter();
const { t } = useTranslation();
const proposals = useProposalClient();
const gov = useVaultGovProposal(props.spend);
const ready = computed(() => (props.spend.load.value.status === 'ready' ? props.spend.load.value : null));
/** The vault's shared address book (GV-33): names on the sheet, and a warning for a new destination. */
const addressBook = useVaultAddressBook(props.spend.walletId, computed(() => ready.value?.context ?? null));
const threshold = computed(() => ready.value?.context.threshold ?? 0);
const ownerCount = computed(() => ready.value?.context.owners.length ?? 0);

const text = ref('');
const memo = ref('');
const publicMessage = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
const utxos = ref<Cardano.Utxo[]>([]);
const list = ref<PayoutList | null>(null);
const parts = ref<readonly PayoutPart[]>([]);
const reviews = ref<readonly SpendReview[]>([]);
const splitting = ref(false);
const splitError = ref<string | null>(null);
// The release cap (GV-37) of any vault of this wallet the list pays.
const spendCap = useVaultSpendCap();
/**
 * The reviews the release cap passed, the very array: nothing is offered to sign until the cap has
 * answered for these transactions, and an edit drops it at once.
 */
const capCleared = shallowRef<readonly SpendReview[] | null>(null);
/** Parts already proposed, by transaction id: a retry after a failure goes on from the first one left. */
const proposedByTx = new Map<string, string>();
/**
 * Which run of the check may publish: every edit and every new run moves it on, so a run that
 * started for an earlier list never publishes that list's parts, reviews or cap answer.
 */
let checkGeneration = 0;
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.spend');
const signing = ref(false);
const signError = ref<string | null>(null);
const progress = ref('');

/** The vault's UTxOs, read once when the dialog opens: the list is checked against what it holds. */
async function readHoldings(): Promise<void> {
  const current = ready.value;
  if (!current) return;
  try {
    utxos.value = vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context);
  } catch {
    utxos.value = [];
  }
}

function holdings() {
  const total = utxoTotal(utxos.value);
  return { lovelace: total.lovelace, assets: new Map([...total.assets].map(([id, q]) => [String(id), q])) };
}

const tokenLabel = (id: string): string => tokenName({ assetNameHex: id.slice(56) }) || `${id.slice(0, 8)}…`;
const shortAddress = (address: string): string => (address.length > 24 ? `${address.slice(0, 14)} … ${address.slice(-6)}` : address);
const adaOf = (lovelace: bigint): string => adaText(lovelace);

/** Reads the list, and builds it into proposals only when every row and the vault's holdings allow. */
async function check(): Promise<void> {
  const mine = ++checkGeneration;
  const stale = (): boolean => mine !== checkGeneration;
  const current = ready.value;
  // This run owns the loading state now; an earlier run left it as it was.
  splitting.value = false;
  parts.value = [];
  reviews.value = [];
  capCleared.value = null;
  splitError.value = null;
  if (!current || !text.value.trim()) {
    list.value = null;
    return;
  }
  const params = props.spend.protocolParameters.value as { coinsPerUtxoByte?: number } | null;
  const parsed = parsePayoutList(text.value, { networkId: current.context.networkId, holdings: holdings(), coinsPerUtxoByte: Number(params?.coinsPerUtxoByte ?? 0) });
  list.value = parsed;
  if (parsed.rows.length === 0 || parsed.problems.length > 0 || parsed.shortfalls.length > 0) return;
  const slot = props.spend.currentSlot.value;
  if (!params || slot === null) {
    splitError.value = t('gerovault.payout.notSynced');
    return;
  }
  splitting.value = true;
  try {
    const split = await splitPayout(parsed.rows, {
      publicMessage: publicMessage.value,
      context: current.context,
      utxos: utxos.value,
      protocolParameters: params as Parameters<typeof splitPayout>[1]['protocolParameters'],
      currentSlot: slot,
      txCbor: current.reader.txCbor,
    });
    if (stale() || text.value.trim() === '' || list.value !== parsed) return;
    if (split.ok === false) {
      splitError.value = t(`gerovault.payout.splitFailed.${split.reason}`);
      return;
    }
    if (!(await ownLedgerCanSign(props.spend.wallet.value as Parameters<typeof ownLedgerCanSign>[0], current.context, split.parts.map(part => part.bundle)))) {
      if (!stale()) splitError.value = t(unsignableBuildKey(props.spend.wallet.value as Parameters<typeof unsignableBuildKey>[0]));
      return;
    }
    const reviewed = await Promise.all(split.parts.map(part => reviewBundle(part.bundle, current.context, { currentSlot: slot, knownVaults: current.knownVaults })));
    if (stale()) return;
    parts.value = split.parts;
    reviews.value = reviewed;
    if (reviews.value.some(r => r.status !== 'ready')) {
      splitError.value = t('gerovault.payout.refused');
      return;
    }
    const planned = reviews.value;
    const capped = await spendCap.check(current.record, planned);
    if (stale() || reviews.value !== planned) return;
    if (capped) splitError.value = depositBlockMessage(capped, t);
    else capCleared.value = planned;
  } finally {
    if (!stale()) splitting.value = false;
  }
}
const checkSoon = debounce(() => { void check(); }, 400);
watch([text, publicMessage], () => {
  progress.value = '';
  signError.value = null;
  // The list on screen is no longer the one built: nothing stays signable until it is built again,
  // and a check still running for the earlier list publishes nothing.
  checkGeneration++;
  parts.value = [];
  reviews.value = [];
  capCleared.value = null;
  checkSoon();
});

async function importFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  text.value = await file.text();
  if (input) input.value = '';
}

const firstProblem = computed(() => list.value?.problems[0] ?? null);
function problemText(problem: PayoutRowProblem): string {
  if (problem.problem === 'wrong_network') return t('gerovault.payout.problem.wrong_network', { network: ready.value?.context.network ?? '' });
  if (problem.problem === 'below_min_ada') return t('gerovault.payout.problem.below_min_ada', { amount: adaOf(BigInt(problem.detail ?? '0')) });
  return t(`gerovault.payout.problem.${problem.problem}`, { token: problem.detail ?? '' });
}
const shortfallText = computed(() => {
  const first = list.value?.shortfalls[0];
  if (!first) return '';
  return first.unit === 'lovelace'
    ? t('gerovault.payout.shortAda', { need: adaOf(first.need), have: adaOf(first.have) })
    : t('gerovault.payout.shortToken', { token: tokenLabel(first.unit), need: first.need.toString(), have: first.have.toString() });
});

/** The rows to fix (at most ten), with what is wrong with each. */
const tableRows = computed(() => {
  const l = list.value;
  if (!l) return [];
  type Line = { line: number; to: string; ada: string; tokens: string; bad: boolean };
  const lines = new Map<number, Line>();
  // Payable rows are not listed here: once built, each proposal's sheet shows every payment with its
  // full address (GV-62). A shortened address is never what an owner signs from.
  for (const problem of l.problems.slice(0, 10)) {
    const first = problem.text.split(/[,;\t]/)[0]?.trim() ?? '';
    lines.set(problem.line, { line: problem.line, to: shortAddress(first), ada: '', tokens: problemText(problem), bad: true });
  }
  return [...lines.values()].sort((a, b) => a.line - b.line);
});

const receipt = computed(() => {
  const l = list.value;
  const ps = parts.value;
  const rs = reviews.value;
  if (!l || ps.length === 0 || rs.length !== ps.length || rs.some(r => r.status !== 'ready') || splitError.value || capCleared.value !== rs) return null;
  let fees = 0n;
  let leaves = 0n;
  for (const r of rs) {
    if (r.status !== 'ready') continue;
    fees += r.fee;
    leaves += r.leaves.lovelace;
  }
  const tokens = [...l.totals.assets].map(([id, q]) => `${q.toString()} ${tokenLabel(id)}`);
  return {
    payments: l.rows.length,
    parts: ps.length,
    ranges: ps.map(p => `${p.rows[0].line}–${p.rows[p.rows.length - 1].line}`).join(', '),
    totals: [`${adaOf(l.totals.lovelace)} ADA`, ...tokens].join(' · '),
    fees: adaOf(fees),
    leaves: `${adaOf(leaves)} ADA`,
  };
});

/** Why signing here is not offered: a hardware wallet, with more than one part to sign. */
const blockReason = computed(() => (receipt.value && !gov.signsHere.value
  ? t(parts.value.length > 1 ? 'gerovault.payout.hardwareMany' : 'gerovault.payout.hardwareOne')
  : ''));

/** Each part, reviewed again in the composable, signed with the same password, and proposed in order. */
async function proposeAll(password: string, rootKeyBytes?: Uint8Array): Promise<void> {
  const current = ready.value;
  const id = props.spend.walletId.value;
  // The parts on screen, frozen for this signature: only what the cap passed and the sheets show.
  const all = parts.value;
  const frozen = reviews.value;
  if (!current || id === null || signing.value || all.length === 0 || capCleared.value !== frozen || frozen.length !== all.length) {
    rootKeyBytes?.fill(0);
    return;
  }
  signing.value = true;
  signError.value = null;
  const proposed: string[] = [];
  try {
    if (all.length > 1) {
      // Several proposals need the vault's room: the spend page holds one transaction at a time.
      const { room } = await proposals.sync(id, current.context.vaultId);
      if (!room.available) {
        signError.value = t('gerovault.payout.noRoom');
        return;
      }
    }
    const note = memo.value.trim() || t('gerovault.payout.defaultMemo', { n: list.value?.rows.length ?? 0 });
    for (let i = 0; i < all.length; i++) {
      progress.value = all.length > 1 ? t('gerovault.payout.progress', { done: i, total: all.length }) : '';
      const txId = all[i].bundle.txId;
      // Proposed by an earlier attempt: the co-owners already have it, and a second request is never sent.
      const earlier = proposedByTx.get(txId);
      if (earlier) {
        proposed.push(earlier);
        continue;
      }
      // Each sheet was reviewed for exactly this transaction.
      if (parts.value !== all || frozen[i]?.txId !== txId) {
        signError.value = t('gerovault.payout.changed');
        return;
      }
      const partMemo = all.length > 1 ? `${note} · ${i + 1}/${all.length}` : note;
      if (!(await gov.prepareBundle(all[i].bundle, partMemo.slice(0, MAX_MEMO_CHARS)))) {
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

function reset(): void {
  text.value = '';
  memo.value = '';
  publicMessage.value = '';
  list.value = null;
  parts.value = [];
  reviews.value = [];
  capCleared.value = null;
  proposedByTx.clear();
  splitError.value = null;
  signError.value = null;
  progress.value = '';
  gov.reset();
}

watch(() => props.isOpen, open => { if (open) void readHoldings(); }, { immediate: true });

function close(): void {
  if (signing.value) return;
  reset();
  emit('close');
}
</script>

<style scoped lang="scss">
.payout { display: flex; flex-direction: column; gap: var(--g-s-4); }
.payout__text { margin: 0; color: var(--g-text-2); }
.payout__field { display: flex; flex-direction: column; gap: var(--g-s-2); }
.payout__row { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); }
.payout__strong { color: var(--g-text-1); }
.payout__file { display: none; }
.payout__paste :deep(textarea) { font-family: var(--g-font-mono); font-size: 12px; }
.payout__table-wrap { padding: var(--g-s-1) var(--g-s-2); overflow-x: auto; }
.payout__table { width: 100%; border-collapse: collapse; font-size: 13px; }
.payout__table th { font-size: 11px; font-weight: 550; color: var(--g-text-3); text-align: left; padding: var(--g-s-1) var(--g-s-2); border-bottom: 1px solid var(--g-hairline-2); }
.payout__table td { padding: var(--g-s-2); border-bottom: 1px solid var(--g-hairline-1); color: var(--g-text-1); }
.payout__num { text-align: right; }
.payout__mono { color: var(--g-text-2); }
.payout__bad td { background: var(--g-error-fill); }
.payout__table td.payout__bad-text { color: var(--g-error); }
.payout__receipt { display: flex; flex-direction: column; padding: var(--g-s-2) var(--g-s-4); }
.payout__rrow { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--g-s-3); padding: var(--g-s-2) 0; border-bottom: 1px solid var(--g-hairline-1); }
.payout__rrow:last-child { border-bottom: 0; }
.payout__rrow--total .payout__rk, .payout__rrow--total .payout__rv { color: var(--g-text-1); font-weight: 600; }
.payout__rk { display: flex; flex-direction: column; gap: 2px; color: var(--g-text-2); }
.payout__rk small { color: var(--g-text-3); }
.payout__rv { color: var(--g-text-1); text-align: right; }
.payout__loading { display: flex; }
.payout__sheets { display: flex; flex-direction: column; gap: var(--g-s-3); max-height: 420px; overflow-y: auto; }
.payout__sheets-head { display: flex; align-items: center; justify-content: space-between; gap: var(--g-s-2); }
.payout__sheets-title { margin: 0; }
.payout__sheet { display: flex; flex-direction: column; gap: var(--g-s-1); }
.payout__skeleton { height: 120px; width: 100%; border-radius: var(--g-r-card); }
.payout__foot { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
</style>
