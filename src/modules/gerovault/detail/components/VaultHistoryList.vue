<template>
  <!-- The vault's ledger, as the design canvas draws History: when, what happened in words, the other
       side, the signed amount and the fee. A row opens its details in place; the transaction id is
       there, with copy and the explorer, and is no longer what the row is about. -->
  <section class="vault-history glass-panel" data-test="vault-history" :aria-busy="state === 'loading' ? 'true' : 'false'">
    <div class="vault-history__head">
      <h2 class="t-heading">{{ $t('gerovault.tabs.history') }}</h2>
      <InfoTooltip :label="$t('gerovault.detail.history.aboutLabel')" :text="$t('gerovault.detail.history.about')" />
      <!-- The ledger export (GV-45). -->
      <GButton v-if="state === 'ready' && entries.length > 0" tier="tertiary" compact class="vault-history__export" data-test="vault-history-export" @click="$emit('export')">
        <v-icon size="small" start aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.export.open') }}
      </GButton>
    </div>

    <div v-if="state === 'loading' || state === 'idle'" class="g-skeleton vault-history__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <p v-else-if="state === 'unavailable'" class="t-body-sm">{{ $t('gerovault.detail.chainUnavailable') }}</p>
    <ErrorState v-else-if="state === 'error'" :message="$t('gerovault.detail.history.failed')" retryable @retry="$emit('retry')" />
    <EmptyState v-else-if="entries.length === 0" icon="mdi-history" :message="$t('gerovault.tabEmpty.history')" />
    <template v-else>
      <div class="t-label vault-history__columns" aria-hidden="true">
        <span>{{ $t('common.time') }}</span>
        <span>{{ $t('gerovault.history.column.event') }}</span>
        <span>{{ $t('gerovault.history.column.counterparty') }}</span>
        <span class="vault-history__end">{{ $t('gerovault.history.column.amount') }}</span>
        <span class="vault-history__end">{{ $t('gerovault.history.fee') }}</span>
        <span></span>
      </div>
      <ul class="vault-history__list" data-test="vault-history-list">
        <li
          v-for="{ item, view, entry, proposal, isOpen } in rows"
          :key="item.txHash"
          :ref="el => keepRow(item.txHash, el)"
          class="vault-history__item"
          :class="{ 'vault-history__item--open': isOpen }"
          data-test="vault-history-row"
          :data-tx="item.txHash"
        >
          <div class="vault-history__row">
            <!-- The whole row opens its details: this button is stretched over it. -->
            <button
              type="button"
              class="vault-history__toggle"
              :aria-expanded="isOpen ? 'true' : 'false'"
              :aria-controls="`${panelId}-${item.txHash}`"
              :aria-label="$t('gerovault.history.toggle', { title: view.title })"
              data-test="vault-history-toggle"
              @click="$emit('open', isOpen ? null : item.txHash)"
            ></button>

            <div class="vault-history__when">
              <span class="t-body-sm g-mono" data-test="vault-history-time">{{ item.blockTime !== null ? formatTime(item.blockTime) : $t('gerovault.detail.history.pending') }}</span>
              <span class="t-caption g-mono vault-history__dim" data-test="vault-history-block">
                <template v-if="item.blockHeight !== null">{{ $t('gerovault.detail.history.block', { height: item.blockHeight.toLocaleString('en-US') }) }}</template>
                <template v-if="item.blockHeight !== null && agoOf(item)"> · </template>{{ agoOf(item) }}
              </span>
            </div>

            <div class="vault-history__event">
              <!-- A transaction that came from a proposal is named by the proposal's note, and opens it. -->
              <router-link v-if="view.proposalId" class="t-body vault-history__title vault-history__link" :to="proposalTo(view.proposalId)" data-test="vault-history-title">{{ view.title }}</router-link>
              <span v-else class="t-body vault-history__title" data-test="vault-history-title">{{ view.title }}</span>
              <StateChip v-if="view.kindText" :tone="view.tone" data-test="vault-history-kind">{{ view.kindText }}</StateChip>
              <span v-if="view.tag" class="vault-history__tag" data-test="vault-history-tag">{{ view.tag }}</span>
            </div>

            <span class="t-body-sm vault-history__party" data-test="vault-history-party">{{ view.counterparty }}</span>

            <div class="vault-history__amount vault-history__end">
              <span class="t-body g-mono" :class="`vault-history__amount--${view.tone}`" data-test="vault-history-amount">{{ view.amountText }}</span>
              <span v-if="view.assetsText" class="t-caption g-mono vault-history__dim" data-test="vault-history-assets">{{ view.assetsText }}</span>
            </div>

            <span class="t-caption g-mono vault-history__dim vault-history__end" data-test="vault-history-fee">{{ entry?.feeFromVault ? adaText(entry.fee) : '' }}</span>

            <v-icon class="vault-history__chevron" size="small" aria-hidden="true">{{ isOpen ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
          </div>

          <div v-if="isOpen" :id="`${panelId}-${item.txHash}`" class="glass-tier vault-history__details" data-test="vault-history-details">
            <dl class="vault-history__facts">
              <div class="vault-history__fact vault-history__fact--wide">
                <dt class="t-caption">{{ $t('gerovault.spend.sheet.txId') }}</dt>
                <dd class="vault-history__tx">
                  <ChunkedValue :value="item.txHash" copy :copy-label="$t('gerovault.detail.history.copyTx')" testid="vault-history-tx" />
                  <ExplorerLink type="tx" :id="item.txHash" x-small :network="explorerNetwork" />
                </dd>
              </div>
              <div class="vault-history__fact">
                <dt class="t-caption">{{ $t('common.time') }}</dt>
                <dd class="t-body-sm g-num" data-test="vault-history-details-time">
                  {{ item.blockTime !== null ? formatFull(item.blockTime) : $t('gerovault.detail.history.pending') }}
                  <template v-if="item.blockHeight !== null"> · {{ $t('gerovault.detail.history.block', { height: item.blockHeight.toLocaleString('en-US') }) }}</template>
                </dd>
              </div>
              <div v-if="entry" class="vault-history__fact">
                <dt class="t-caption">{{ $t(entry.feeFromVault ? 'gerovault.spend.sheet.fee' : 'gerovault.history.fee') }}</dt>
                <dd class="t-body-sm g-num" data-test="vault-history-details-fee">{{ $t('gerovault.spend.ada', { amount: adaText(entry.fee) }) }}</dd>
              </div>
            </dl>

            <!-- Not read on this device: the id above is all that is known, and nothing is guessed. -->
            <GNote v-if="!entry" icon="mdi-information-outline" role="status" data-test="vault-history-unread">
              {{ $t(view.kind === 'reading' ? 'gerovault.history.reading' : 'gerovault.history.unread') }}
            </GNote>
            <template v-else>
              <GNote v-if="entry.kind === 'unknown'" icon="mdi-information-outline" role="status" data-test="vault-history-unknown">{{ $t('gerovault.history.unknown') }}</GNote>

              <div class="vault-history__flows">
                <section v-if="entry.feeFromVault" class="vault-history__flow" data-test="vault-history-left">
                  <h3 class="t-label">{{ $t('gerovault.spend.sheet.leaves') }}</h3>
                  <VaultValue :value="entry.left" :details="detailsVisible" />
                  <ul v-if="detailsVisible" class="vault-history__refs">
                    <li v-for="input in entry.inputs.filter(i => i.party === 'vault')" :key="`${input.txId}#${input.index}`" class="t-caption g-mono">{{ input.txId }}#{{ input.index }}</li>
                  </ul>
                </section>
                <section class="vault-history__flow" data-test="vault-history-outputs">
                  <h3 class="t-label">{{ $t('gerovault.history.outputs') }}</h3>
                  <ul class="vault-history__outputs">
                    <li v-for="output in entry.outputs" :key="output.index" class="vault-history__output" data-test="vault-history-output">
                      <div class="vault-history__to">
                        <span v-if="output.party !== 'external'" class="t-body-sm vault-history__name" data-test="vault-history-output-name">{{ partyName(output.address, output.party, names) }}</span>
                        <ChunkedAddress v-if="output.party === 'external' || detailsVisible" :address="output.address" />
                      </div>
                      <VaultValue :value="output.value" :details="detailsVisible" align-end />
                    </li>
                  </ul>
                </section>
              </div>

              <p v-if="senders(entry).length > 0" class="t-body-sm vault-history__line" data-test="vault-history-from">
                <span class="vault-history__dim">{{ $t('gerovault.history.from') }}</span> {{ senders(entry).join(', ') }}
              </p>
            </template>

            <p v-if="proposal" class="t-body-sm vault-history__line" data-test="vault-history-proposal">
              <span class="vault-history__dim">{{ $t('gerovault.proposals.title') }}</span>
              <router-link class="vault-history__link" :to="proposalTo(proposal.proposalId)" data-test="vault-history-proposal-link">{{ view.title }}</router-link>
              <template v-if="proposal.signed.length > 0">
                · <span class="vault-history__dim">{{ $t('gerovault.history.signedBy') }}</span>
                <span data-test="vault-history-signers">{{ proposal.signed.map(ownerName).join(', ') }}</span>
              </template>
            </p>
          </div>
        </li>
      </ul>
      <GButton v-if="more" tier="secondary" compact :loading="loadingMore" data-test="vault-history-more" @click="$emit('more')">
        {{ $t('gerovault.detail.history.more') }}
      </GButton>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, getCurrentScope, nextTick, onScopeDispose, ref, useId, watch, type ComponentPublicInstance } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';
import type { ChainReadState } from '@/modules/gerovault/detail/useVaultChain';
import { GEROVAULT_PROPOSAL_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { agoLine, historyRow, partyName, type HistoryNames, type HistoryProposal } from '@/modules/gerovault/history/historyDisplay';
import type { LedgerEntry } from '@/modules/gerovault/history/ledger';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { adaText } from '@/modules/gerovault/spend/display';
import ChunkedAddress from '@/modules/gerovault/spend/components/ChunkedAddress.vue';
import VaultValue from '@/modules/gerovault/spend/components/VaultValue.vue';
import ChunkedValue from './ChunkedValue.vue';

defineOptions({ name: 'VaultHistoryList' });

const props = withDefaults(defineProps<{
  state: ChainReadState;
  /** The transactions the chain reader lists for the vault's address, newest first. */
  entries: readonly VaultHistoryEntry[];
  more: boolean;
  loadingMore: boolean;
  network: VaultNetwork;
  /** The vault this history belongs to, for the links to its proposals. */
  vaultId?: string;
  /** What each transaction did, worked out on this device (`useVaultLedger`), by transaction id. */
  ledger?: ReadonlyMap<string, LedgerEntry>;
  /** Transactions still being read. */
  reading?: ReadonlySet<string>;
  /** The proposals this device holds, by the id of their transaction. */
  proposals?: ReadonlyMap<string, HistoryProposal>;
  names?: HistoryNames;
  /** An owner's name by payment key hash, for "signed by". */
  ownerName?: (credential: string) => string;
  /** The transaction whose details are open (the route names it), or null. */
  open?: string | null;
  detailsVisible?: boolean;
  /** Injected in tests. */
  now?: () => number;
}>(), {
  vaultId: '',
  ledger: () => new Map(),
  reading: () => new Set(),
  proposals: () => new Map(),
  names: () => ({ vault: '', wallet: '' }),
  ownerName: (credential: string) => credential.slice(0, 8),
  open: null,
  detailsVisible: false,
  now: () => Date.now(),
});
defineEmits<{ (e: 'retry'): void; (e: 'more'): void; (e: 'open', txHash: string | null): void; (e: 'export'): void }>();

const { t } = useTranslation();
const panelId = useId();

const nowMs = ref(props.now());
const timer = setInterval(() => { nowMs.value = props.now(); }, 30_000);
if (getCurrentScope()) onScopeDispose(() => clearInterval(timer));

const rows = computed(() => props.entries.map(item => {
  const hash = item.txHash.toLowerCase();
  const entry = props.ledger.get(hash);
  const proposal = props.proposals.get(hash);
  return { item, entry, proposal, view: historyRow(item, entry, props.reading.has(hash), proposal, props.names, t), isOpen: props.open === item.txHash };
}));

const agoOf = (item: VaultHistoryEntry): string => agoLine(item.blockTime, nowMs.value, t);
const proposalTo = (proposalId: string) => ({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: props.vaultId, proposalId } });

/** Who paid in, for a deposit: each address once, by name when it is this wallet. */
function senders(entry: LedgerEntry): string[] {
  if (entry.kind !== 'received') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const input of entry.inputs) {
    if (input.address === undefined || input.party === undefined || seen.has(input.address)) continue;
    seen.add(input.address);
    out.push(input.party === 'external' ? input.address : partyName(input.address, input.party, props.names));
  }
  return out;
}

/** The explorer names networks as the wallet record does ('Preprod'). */
const explorerNetwork = computed(() => props.network.charAt(0).toUpperCase() + props.network.slice(1));

const short = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const formatTime = (unixSeconds: number): string => short.format(new Date(unixSeconds * 1000));
const formatFull = (unixSeconds: number): string => full.format(new Date(unixSeconds * 1000));

// A row opened from elsewhere (the Last activity tile, a proposal) is brought into view.
const rowEls = new Map<string, Element>();
function keepRow(txHash: string, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof Element) rowEls.set(txHash, el);
  else rowEls.delete(txHash);
}
watch(() => [props.open, props.entries.length] as const, async ([open]) => {
  if (!open) return;
  await nextTick();
  const el = rowEls.get(open);
  if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
}, { immediate: true });
</script>

<style scoped>
.vault-history {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
  /* The columns follow the room the list has, not the window (the drawer takes its share). */
  container-type: inline-size;
}
.vault-history__head {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
}
.vault-history__export {
  margin-left: auto;
}
.vault-history__head h2,
.vault-history p,
.vault-history h3 {
  margin: 0;
}
.vault-history__skeleton {
  height: var(--g-row-h-panel);
}
.vault-history__columns,
.vault-history__row {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) minmax(160px, 2fr) minmax(120px, 1.4fr) minmax(120px, 1.2fr) minmax(64px, 0.6fr) var(--g-s-5);
  align-items: center;
  gap: var(--g-s-3);
}
.vault-history__columns {
  padding: 0 var(--g-s-2);
  color: var(--g-text-3);
}
.vault-history__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.vault-history__item {
  border-top: 1px solid var(--g-hairline-1);
}
.vault-history__row {
  position: relative;
  padding: var(--g-s-3) var(--g-s-2);
  border-radius: var(--g-r-control);
}
.vault-history__row:hover {
  background: var(--g-hairline-1);
}
.vault-history__toggle {
  position: absolute;
  inset: 0;
  background: transparent;
  border: 0;
  border-radius: inherit;
  cursor: pointer;
}
.vault-history__when,
.vault-history__event,
.vault-history__amount {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-history__event {
  align-items: flex-start;
}
.vault-history__title {
  max-width: 100%;
  overflow: hidden;
  color: var(--g-text-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Above the stretched button, so the proposal's own link is what a click on it follows. */
.vault-history__link {
  position: relative;
  z-index: 1;
  color: var(--g-accent);
  text-decoration: none;
}
.vault-history__link:hover {
  text-decoration: underline;
}
.vault-history__party {
  min-width: 0;
  overflow: hidden;
  color: var(--g-text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vault-history__end {
  align-items: flex-end;
  text-align: end;
}
.vault-history__dim {
  color: var(--g-text-3);
}
.vault-history__amount--success {
  color: var(--g-success);
}
.vault-history__amount--error,
.vault-history__amount--neutral {
  color: var(--g-text-1);
}
.vault-history__chevron {
  color: var(--g-text-3);
}
.vault-history__details {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin: 0 0 var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.vault-history__facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-3) var(--g-s-4);
  margin: 0;
}
.vault-history__fact--wide {
  grid-column: 1 / -1;
}
.vault-history__fact dt {
  color: var(--g-text-3);
}
.vault-history__fact dd {
  margin: 0;
  min-width: 0;
}
.vault-history__tx {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-1);
}
.vault-history__flows {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: var(--g-s-4);
}
.vault-history__flow {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
}
.vault-history__flow h3 {
  color: var(--g-text-3);
}
.vault-history__flow:only-child {
  grid-column: 1 / -1;
}
.vault-history__refs,
.vault-history__outputs {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
.vault-history__refs li {
  overflow-wrap: anywhere;
}
.vault-history__output {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-4);
  padding-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
}
.vault-history__output:first-child {
  padding-top: 0;
  border-top: 0;
}
.vault-history__to {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-history__name {
  color: var(--g-text-1);
}
.vault-history__line {
  overflow-wrap: anywhere;
}
@container (max-width: 760px) {
  .vault-history__columns {
    display: none;
  }
  .vault-history__row {
    grid-template-columns: minmax(0, 1fr) auto var(--g-s-5);
    grid-template-areas:
      'event amount chevron'
      'party when chevron';
    gap: var(--g-s-1) var(--g-s-3);
  }
  .vault-history__event { grid-area: event; }
  .vault-history__amount { grid-area: amount; }
  .vault-history__party { grid-area: party; }
  .vault-history__when { grid-area: when; align-items: flex-end; }
  .vault-history__chevron { grid-area: chevron; }
  .vault-history__row > [data-test='vault-history-fee'] { display: none; }
  .vault-history__flows,
  .vault-history__facts {
    grid-template-columns: minmax(0, 1fr);
  }
}
.vault-history__tag { display: inline-flex; align-items: center; height: 20px; padding: 0 var(--g-s-2); border-radius: var(--g-r-pill); border: 1px solid var(--g-hairline-2); color: var(--g-text-2); font-size: 12px; }
</style>
