<template>
  <!-- The vault's History as the design canvas draws it: what the month did (four tiles), then the
       transactions by day. A row says what happened, to or from whom, who signed, and the amount;
       it opens in place into the flow diagram of the transaction and its facts. Everything with an
       amount comes from the ledger this device worked out; a row it could not read says so. -->
  <section class="vault-history glass-panel table-frost" data-test="vault-history" :aria-busy="state === 'loading' ? 'true' : 'false'">
    <div class="vault-history__top">
      <div class="vault-history__heading">
        <div class="vault-history__head">
          <h2 class="t-heading">{{ $t('gerovault.tabs.history') }}</h2>
          <InfoTooltip :label="$t('gerovault.detail.history.aboutLabel')" :text="$t('gerovault.detail.history.about')" />
          <!-- Ledger or Tax (Nexus's tax data, `VaultTaxPanel`). -->
          <HistoryViewSwitch v-if="viewSwitch" class="vault-history__view" :model-value="'ledger'" @update:model-value="$emit('view', $event)" />
        </div>
        <!-- What this device checked, of the rows shown. -->
        <span v-if="hasRows" class="vault-history__checked">
          <span class="t-caption" data-test="vault-history-reconciled">
            <v-icon v-if="allChecked" size="14" color="var(--g-success)" aria-hidden="true">mdi-check</v-icon>
            {{ checkedText }}
          </span>
          <InfoTooltip :label="$t('gerovault.history.reconciledLabel')" :text="$t('gerovault.history.reconciledAbout')" />
        </span>
      </div>

      <!-- The month, the filters and the export (GV-34, GV-45). -->
      <div v-if="hasRows" class="vault-history__toolbar" data-test="vault-history-toolbar">
        <v-select
          v-model="month"
          :items="monthItems"
          item-title="title"
          item-value="value"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="vault-history__month"
          :aria-label="$t('gerovault.history.month')"
          data-test="vault-history-month"
        />
        <div class="vault-history__filters" role="group" :aria-label="$t('gerovault.history.filter.label')">
          <button
            v-for="f in HISTORY_FILTERS"
            :key="f"
            type="button"
            class="t-body-sm vault-history__filter"
            :class="{ 'vault-history__filter--on': filter === f }"
            :aria-pressed="filter === f"
            :data-test="`vault-history-filter-${f}`"
            @click="filter = f"
          >{{ $t(`gerovault.history.filter.${f}`) }}</button>
        </div>
        <GButton tier="tertiary" compact data-test="vault-history-activity" @click="$emit('activity')">{{ $t('gerovault.activity.open') }}</GButton>
        <GButton tier="secondary" compact data-test="vault-history-export" @click="$emit('export')">{{ $t('gerovault.export.open') }}</GButton>
      </div>
    </div>

    <!-- Loading holds the room the tiles and the first rows take, so nothing jumps when they arrive. -->
    <div v-if="state === 'loading' || state === 'idle'" class="vault-history__loading" role="status" :aria-label="$t('common.loading')">
      <div class="vault-history__summary">
        <div v-for="n in 4" :key="n" class="g-skeleton vault-history__tile-skeleton"></div>
      </div>
      <div v-for="n in 3" :key="n" class="g-skeleton vault-history__row-skeleton"></div>
    </div>
    <p v-else-if="state === 'unavailable'" class="t-body-sm">{{ $t('gerovault.detail.chainUnavailable') }}</p>
    <ErrorState v-else-if="state === 'error'" :message="$t('gerovault.detail.history.failed')" retryable @retry="$emit('retry')" />
    <EmptyState v-else-if="entries.length === 0" icon="mdi-history" :message="$t('gerovault.tabEmpty.history')" />
    <template v-else>
      <!-- What the shown month did to the vault, from the same rows read on this device. -->
      <div class="vault-history__summary" data-test="vault-history-summary">
        <div v-for="tile in tiles" :key="tile.id" class="glass-tier vault-history__tile" :data-test="`vault-history-sum-${tile.id}`">
          <span class="t-label">{{ tile.label }}</span>
          <span class="t-heading g-num vault-history__tile-value" :class="tile.tone">{{ tile.value }}</span>
          <span class="t-caption">{{ tile.caption }}</span>
        </div>
      </div>
      <p v-if="summary.excluded > 0" class="t-caption" data-test="vault-history-sum-excluded">{{ excludedText }}</p>

      <p v-if="shownRows.length === 0" class="t-body-sm vault-history__dim" data-test="vault-history-none">{{ $t('gerovault.history.none') }}</p>
      <div class="vault-history__days" data-test="vault-history-list">
        <section v-for="group in groups" :key="group.key || 'untimed'" class="vault-history__group" data-test="vault-history-day" :data-day="group.key">
          <div class="vault-history__day">
            <h3 class="t-body-sm vault-history__day-name" data-test="vault-history-day-label">{{ dayLabel(group) }}</h3>
            <span class="t-caption g-num" data-test="vault-history-day-net">{{ netText(group) }}</span>
          </div>
          <ul class="vault-history__list">
            <li
              v-for="{ item, view, entry, proposal, comments, metadata, isOpen, look } in group.rows"
              :key="item.txHash"
              :ref="el => keepRow(item.txHash, el)"
              class="vault-history__item"
              data-test="vault-history-row"
              :data-tx="item.txHash"
            >
              <button
                type="button"
                class="vault-history__row"
                :aria-expanded="isOpen ? 'true' : 'false'"
                :aria-controls="`${panelId}-${item.txHash}`"
                data-test="vault-history-toggle"
                @click="$emit('open', isOpen ? null : item.txHash)"
              >
                <span class="vault-history__icon" :class="`vault-history__icon--${look.tone}`" :data-kind="look.tone" aria-hidden="true" data-test="vault-history-icon">
                  <v-icon size="18">{{ look.icon }}</v-icon>
                </span>

                <span class="vault-history__main">
                  <span class="t-body vault-history__title" data-test="vault-history-title">{{ view.title }}</span>
                  <span class="t-caption vault-history__meta">
                    <span class="g-num" data-test="vault-history-time">{{ item.blockTime !== null ? formatClock(item.blockTime) : $t('gerovault.detail.history.pending') }}</span>
                    <span v-if="look.direction && view.counterparty" class="vault-history__party-line" data-test="vault-history-party-line">
                      {{ $t(look.direction === 'to' ? 'gerovault.history.to' : 'gerovault.history.from') }}
                      <b class="vault-history__party" data-test="vault-history-party">{{ view.counterparty }}</b>
                    </span>
                    <StateChip v-if="entry?.dustEvent" data-test="vault-history-policy-event">{{ $t('gerovault.detail.history.policyEvent') }}</StateChip>
                    <StateChip v-for="area in look.areas" :key="area" data-test="vault-history-area">{{ $t(`gerovault.tabs.${area}`) }}</StateChip>
                    <StateChip v-if="view.tag" data-test="vault-history-tag">{{ view.tag }}</StateChip>
                    <span v-if="entry?.dustEvent" class="g-mono" :title="entry.dustEvent.dustAddress" data-test="vault-history-dust-address">
                      {{ entry.dustEvent.dustAddress.slice(0, 18) }}…{{ entry.dustEvent.dustAddress.slice(-8) }}
                    </span>
                    <span v-if="metadata" class="vault-history__metadata" data-test="vault-history-metadata">
                      <v-icon size="14" aria-hidden="true">mdi-tag-outline</v-icon>
                      {{ metadata }}
                    </span>
                    <!-- Who signed, as this device holds it. -->
                    <span v-if="proposal && proposal.signed.length > 0" class="vault-history__signers" :title="signedByText(proposal)" data-test="vault-history-quorum">
                      <span class="vault-history__avatars" aria-hidden="true">
                        <span v-for="credential in proposal.signed" :key="credential" class="vault-history__avatar">{{ nameInitials(ownerName(credential)) }}</span>
                      </span>
                      <span class="vault-history__signed">{{ signedCountText(proposal) }}</span>
                    </span>
                    <!-- The one status a row shows: still being received. Settled is the default and says nothing. -->
                    <StateChip v-if="statusOf(item).key === 'settling'" tone="warning" data-test="vault-history-status">
                      {{ $t('gerovault.history.receiving', { depth: statusOf(item).depth, total: HISTORY_SETTLED_DEPTH }) }}
                    </StateChip>
                  </span>
                </span>

                <span class="vault-history__amount">
                  <template v-if="look.feeOnly && entry">
                    <span class="t-body g-num vault-history__figure vault-history__figure--muted" data-test="vault-history-amount">{{ $t('gerovault.history.feeAmount', { amount: adaAmount(entry.fee, t) }) }}</span>
                    <span v-if="!entry.dustEvent" class="t-caption vault-history__no-funds" data-test="vault-history-no-funds">{{ $t('gerovault.history.noFundsMoved') }}</span>
                  </template>
                  <template v-else>
                    <span class="t-body g-num vault-history__figure" :class="look.delta" data-test="vault-history-amount">{{ view.amountText }}</span>
                    <span v-if="entry && view.assetsText" class="vault-history__assets" data-test="vault-history-assets">
                      <span class="vault-history__stack" aria-hidden="true">
                        <VaultAssetIcon v-for="token in stackOf(entry)" :key="token.unit" size="sm" :src="token.image" :label="token.name" class="vault-history__stack-icon" />
                      </span>
                      <span class="t-caption g-num">{{ view.assetsText }}</span>
                    </span>
                  </template>
                </span>

                <v-icon class="vault-history__chevron" size="small" aria-hidden="true">{{ isOpen ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
              </button>

              <div v-if="isOpen" :id="`${panelId}-${item.txHash}`" class="glass-tier vault-history__details" data-test="vault-history-details">
                <div v-if="entry?.dustEvent" class="vault-history__dust t-body-sm">
                  <span class="g-mono">{{ entry.dustEvent.dustAddress }}</span>
                  <CopyButton small :value="entry.dustEvent.dustAddress" :label="$t('gerovault.detail.history.copyDust')" />
                  <span>{{ $t(entry.dustEvent.kind === 'dust_registered' ? 'gerovault.dust.sheet.locked' : 'gerovault.dust.sheet.released') }} · {{ adaAmount(entry.dustEvent.mappingLovelace, t) }}</span>
                </div>
                <!-- Not read on this device: the id below is all that is known, and nothing is guessed. -->
                <GNote v-if="!entry" icon="mdi-information-outline" role="status" data-test="vault-history-unread">
                  {{ $t(view.kind === 'reading' ? 'gerovault.history.reading' : 'gerovault.history.unread') }}
                </GNote>
                <template v-else>
                  <GNote v-if="entry.kind === 'unknown'" icon="mdi-information-outline" role="status" data-test="vault-history-unknown">{{ $t('gerovault.history.unknown') }}</GNote>

                  <!-- The diagram first: the wallet's transaction flow, with the vault as "ours". -->
                  <div v-if="flow" class="vault-history__flow" data-test="vault-history-flow">
                    <div class="vault-history__flow-head">
                      <h4 class="t-body vault-history__flow-title">{{ $t('gerovault.history.flow.title') }}</h4>
                      <ul class="t-caption vault-history__legend" data-test="vault-history-legend">
                        <li v-for="mark in flow.legend" :key="mark.id" :data-legend="mark.id">
                          <span class="vault-history__swatch" :class="{ 'vault-history__swatch--dashed': mark.id === 'unchecked' }" :style="{ '--swatch-c': mark.color }" aria-hidden="true"></span>{{ mark.label }}
                        </li>
                      </ul>
                    </div>
                    <TxFlowDiagram
                      :model="flow.model"
                      :token-info="flowTokenInfo"
                      currency-symbol="₳"
                      :labels="flow.labels"
                      :sub-labels="flow.subLabels"
                      :accents="flow.accents"
                    />
                    <p class="t-caption" data-test="vault-history-flow-note">{{ $t('gerovault.history.flow.note') }}</p>
                  </div>

                  <!-- By how much the vault's balance moved: what came back to it, less what it spent. -->
                  <div v-if="change && change.pills.length > 0" class="glass-tier vault-history__change" data-test="vault-history-change">
                    <span class="t-body-sm vault-history__change-title">{{ $t('gerovault.history.change.title') }}</span>
                    <span class="vault-history__pills">
                      <StateChip v-for="pill in change.pills" :key="pill.key" :tone="pill.tone" class="g-num" data-test="vault-history-change-pill">{{ pill.text }}</StateChip>
                    </span>
                    <span v-if="change.breakdown" class="t-caption g-num" data-test="vault-history-change-breakdown">{{ change.breakdown }}</span>
                  </div>
                </template>

                <dl class="vault-history__facts">
                  <div class="vault-history__fact">
                    <dt class="t-label">{{ $t('gerovault.spend.sheet.txId') }}</dt>
                    <dd class="vault-history__tx">
                      <ChunkedValue :value="item.txHash" copy :copy-label="$t('gerovault.detail.history.copyTx')" testid="vault-history-tx" />
                      <ExplorerLink type="tx" :id="item.txHash" x-small :network="explorerNetwork" />
                    </dd>
                  </div>
                  <div class="vault-history__fact">
                    <dt class="t-label">{{ $t('gerovault.history.when') }}</dt>
                    <dd class="t-body-sm g-num vault-history__fact-main" data-test="vault-history-details-time">
                      {{ item.blockTime !== null ? formatFull(item.blockTime) : $t('gerovault.detail.history.pending') }}
                      <template v-if="item.blockHeight !== null"> · {{ $t('gerovault.detail.history.block', { height: item.blockHeight.toLocaleString('en-US') }) }}</template>
                    </dd>
                    <dd class="t-caption vault-history__settlement">
                      <span data-test="vault-history-settlement">{{ settlementText(item.blockHeight, tipHeight, t) }}</span>
                      <InfoTooltip :label="$t('gerovault.history.settledAt')" :text="$t('gerovault.history.settledAbout')" />
                    </dd>
                  </div>
                  <div v-if="entry" class="vault-history__fact">
                    <dt class="t-label">{{ $t(entry.feeFromVault ? 'gerovault.spend.sheet.fee' : 'gerovault.history.fee') }}</dt>
                    <dd class="t-body-sm g-num vault-history__fact-main" data-test="vault-history-details-fee">{{ $t('gerovault.spend.ada', { amount: adaText(entry.fee) }) }}</dd>
                  </div>
                  <div v-if="proposal" class="vault-history__fact" data-test="vault-history-proposal">
                    <dt class="t-label">{{ $t('gerovault.proposals.title') }}</dt>
                    <dd class="t-body-sm vault-history__fact-main">
                      <router-link class="vault-history__link" :to="proposalTo(proposal.proposalId)" data-test="vault-history-proposal-link">{{ view.title }}</router-link>
                    </dd>
                    <!-- Prepared by a proposer device (GV-111): it holds no vault key and signed nothing. -->
                    <!-- The proposer's reference (GV-114): their text, never a verified fact. -->
                    <dd v-if="proposal.reference" class="t-caption" data-test="vault-history-reference">
                      {{ $t('gerovault.notes.reference', { reference: displayLabel(proposal.reference) }) }}
                    </dd>
                    <dd v-if="proposal.preparedBy" class="t-caption" data-test="vault-history-prepared-by">
                      {{ $t('gerovault.proposals.preparedBy', { name: displayLabel(proposal.preparedBy.label) }) }}
                    </dd>
                    <dd v-if="proposal.signed.length > 0" class="t-caption">
                      <i18n-t keypath="gerovault.history.signedByNames">
                        <template #names><span data-test="vault-history-signers">{{ proposal.signed.map(ownerName).join(', ') }}</span></template>
                      </i18n-t>
                      <template v-if="ownerCount > 0"> · {{ signedCountText(proposal) }}</template>
                    </dd>
                  </div>
                </dl>

                <!-- What the vault paid out was signed by its owners; a deposit is anyone's text. -->
                <PublicMessage :lines="entry?.publicMessage" :context="look.direction === 'to' ? 'sent' : 'history'" />
                <!-- The owners' notes on this transaction (GV-114), a deposit's included. -->
                <VaultHistoryNotes
                  :key="`${walletId}:${vaultId}:${item.txHash}`"
                  :notes="comments"
                  :tx-hash="item.txHash.toLowerCase()"
                  :wallet-id="walletId"
                  :vault-id="vaultId"
                  :owner-name="ownerName"
                  :can-add="canAddNote && walletId !== undefined"
                  @added="$emit('note-added')"
                />

                <!-- Every address and amount whole, for whoever checks the diagram against the bytes. -->
                <template v-if="entry">
                  <GButton
                    v-if="!detailsVisible"
                    tier="tertiary"
                    compact
                    class="vault-history__exact-toggle"
                    :aria-expanded="exactOpen ? 'true' : 'false'"
                    data-test="vault-history-exact-toggle"
                    @click="exactOpen = !exactOpen"
                  >{{ $t(exactOpen ? 'gerovault.history.exact.hide' : 'gerovault.history.exact.show') }}</GButton>
                  <div v-if="detailsVisible || exactOpen" class="vault-history__exact" data-test="vault-history-exact">
                    <div class="vault-history__flows">
                      <section v-if="entry.feeFromVault" class="vault-history__io" data-test="vault-history-left">
                        <h4 class="t-label">{{ $t('gerovault.spend.sheet.leaves') }}</h4>
                        <VaultValue :value="entry.left" :details="detailsVisible" />
                        <ul v-if="detailsVisible" class="vault-history__refs">
                          <li v-for="input in entry.inputs.filter(i => i.party === 'vault')" :key="`${input.txId}#${input.index}`" class="t-caption g-mono">{{ input.txId }}#{{ input.index }}</li>
                        </ul>
                      </section>
                      <section class="vault-history__io" data-test="vault-history-outputs">
                        <h4 class="t-label">{{ $t('gerovault.history.outputs') }}</h4>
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
                  </div>
                </template>
              </div>
            </li>
          </ul>
        </section>
      </div>
      <GButton v-if="more" tier="secondary" compact :loading="loadingMore" class="vault-history__more" data-test="vault-history-more" @click="$emit('more')">
        {{ $t('gerovault.detail.history.more') }}
      </GButton>
    </template>
  </section>
</template>

<script setup lang="ts">
import CopyButton from '@/shared/components/CopyButton.vue';
import PublicMessage from '@/shared/components/PublicMessage.vue';
import { computed, getCurrentScope, nextTick, onScopeDispose, ref, useId, watch, type ComponentPublicInstance } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import TxFlowDiagram, { type FlowTokenInfo } from '@/shared/components/TxFlowDiagram.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { displayLabel, type VaultNetwork } from '@/shared/gerovault';
import type { ChainReadState } from '@/modules/gerovault/detail/useVaultChain';
import { GEROVAULT_PROPOSAL_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import VaultAssetIcon from '@/modules/gerovault/assets/VaultAssetIcon.vue';
import VaultHistoryNotes from '@/modules/gerovault/history/VaultHistoryNotes.vue';
import { metadataPreview } from '@/modules/gerovault/history/transactionMetadata';
import type { NoteView } from '@/modules/gerovault/proposals/proposalClient';
import { exactQuantityText } from '@/modules/gerovault/assets/assetDisplay';
import { useVaultAssetMeta } from '@/modules/gerovault/assets/vaultAssetMeta';
import {
  HISTORY_FILTERS,
  HISTORY_SETTLED_DEPTH,
  adaAmount,
  historyRow,
  historyStatus,
  inFilter,
  partyName,
  type HistoryFilter,
  type HistoryNames,
  type HistoryProposal,
  type HistoryRowView,
} from '@/modules/gerovault/history/historyDisplay';
import { balanceChange, dayNet, groupByDay, monthKey, nameInitials, settlementText, summarize, type DayGroup } from '@/modules/gerovault/history/historyGroups';
import type { LedgerEntry, LedgerPolicyArea } from '@/modules/gerovault/history/ledger';
import { flowUnit, ledgerFlow, ledgerFlowLabels, uncheckedInputs } from '@/modules/gerovault/history/ledgerFlow';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import HistoryViewSwitch, { type HistoryView } from '@/modules/tax/HistoryViewSwitch.vue';
import { adaText, tokenName } from '@/modules/gerovault/spend/display';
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
  /** How many owners the vault has, for "2 of 3 signed"; 0 leaves the count out. */
  ownerCount?: number;
  /** The transaction whose details are open (the route names it), or null. */
  open?: string | null;
  detailsVisible?: boolean;
  /** The chain tip's block height, for each row's depth; null while unknown. */
  tipHeight?: number | null;
  /** Shows the Ledger / Tax switch. */
  viewSwitch?: boolean;
  /** The owners' notes by transaction id (GV-114). */
  notes?: ReadonlyMap<string, readonly NoteView[]>;
  /** The open wallet, for adding a note. */
  walletId?: number;
  /** This wallet can post a note for the vault from this device. */
  canAddNote?: boolean;
  /** Injected in tests. */
  now?: () => number;
}>(), {
  viewSwitch: false,
  tipHeight: null,
  notes: () => new Map(),
  walletId: undefined,
  canAddNote: false,
  vaultId: '',
  ledger: () => new Map(),
  reading: () => new Set(),
  proposals: () => new Map(),
  names: () => ({ vault: '', wallet: '' }),
  ownerName: (credential: string) => credential.slice(0, 8),
  ownerCount: 0,
  open: null,
  detailsVisible: false,
  now: () => Date.now(),
});
defineEmits<{ (e: 'retry'): void; (e: 'more'): void; (e: 'open', txHash: string | null): void; (e: 'export'): void; (e: 'activity'): void; (e: 'note-added'): void; (e: 'view', view: HistoryView): void }>();

const { t, tc } = useTranslation();
const panelId = useId();

// "Today" follows the clock while the screen stays open.
const nowMs = ref(props.now());
const timer = setInterval(() => { nowMs.value = props.now(); }, 30_000);
if (getCurrentScope()) onScopeDispose(() => clearInterval(timer));

type IconTone = 'out' | 'in' | 'policy' | 'neutral';
interface RowLook {
  readonly icon: string;
  readonly tone: IconTone;
  /** "To" for a payment, "From" for a deposit; nothing when the other side is the vault itself. */
  readonly direction: 'to' | 'from' | null;
  /** Staking, Governance: what a policy row is about. */
  readonly areas: readonly LedgerPolicyArea[];
  /** Nothing went to anybody else: the row shows the fee, and that no funds moved. */
  readonly feeOnly: boolean;
  /** The class that colours the amount. */
  readonly delta: string;
}

function lookOf(view: HistoryRowView, entry: LedgerEntry | undefined): RowLook {
  const direction = entry?.kind === 'sent' ? 'to' : entry?.kind === 'received' ? 'from' : null;
  const base = { direction, areas: [] as LedgerPolicyArea[], feeOnly: false, delta: '' } as const;
  if (!entry || !view.category) {
    return { ...base, direction: null, icon: view.kind === 'reading' ? 'mdi-timer-sand' : 'mdi-help-circle-outline', tone: 'neutral' };
  }
  const feeOnly = entry.kind === 'moved' && entry.feeFromVault;
  switch (view.category) {
    case 'outgoing': return { ...base, icon: 'mdi-arrow-top-right', tone: 'out', delta: 'delta-down' };
    case 'incoming': return { ...base, icon: 'mdi-arrow-bottom-left', tone: 'in', delta: 'delta-up' };
    case 'income': return { ...base, icon: 'mdi-gift-outline', tone: 'in', delta: 'delta-up' };
    case 'policy': {
      const areas = entry.policyAreas ?? [];
      return {
        ...base,
        areas,
        feeOnly,
        icon: areas.length === 1 && areas[0] === 'governance' ? 'mdi-vote-outline' : 'mdi-sprout-outline',
        tone: 'policy',
        delta: entry.kind === 'sent' ? 'delta-down' : entry.kind === 'received' ? 'delta-up' : '',
      };
    }
    default: return { ...base, feeOnly, icon: 'mdi-swap-horizontal', tone: 'neutral' };
  }
}

const rows = computed(() => props.entries.map(item => {
  const hash = item.txHash.toLowerCase();
  const entry = props.ledger.get(hash);
  const proposal = props.proposals.get(hash);
  const view = historyRow(item, entry, props.reading.has(hash), proposal, props.names, t);
  const comments = props.notes.get(hash) ?? [];
  const metadata = metadataPreview(proposal, comments);
  return { item, entry, proposal, comments, metadata, view, look: lookOf(view, entry), isOpen: props.open === item.txHash };
}));
type Row = (typeof rows.value)[number];

const hasRows = computed(() => props.state === 'ready' && props.entries.length > 0);

// The toolbar (GV-34): a month (all by default) and a filter, over the rows read so far. Months
// and days are the local calendar's, so a row never sits under one day's heading in another month.
const month = ref<string>('all');
const filter = ref<HistoryFilter>('all');
const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const monthItems = computed(() => {
  const keys = [...new Set(props.entries.filter(e => e.blockTime !== null).map(e => monthKey(e.blockTime as number)))];
  return [
    { title: t('gerovault.history.allMonths'), value: 'all' },
    ...keys.map(k => ({ title: monthName.format(new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1)), value: k })),
  ];
});
const monthRows = computed(() => rows.value.filter(({ item }) => month.value === 'all' || (item.blockTime !== null && monthKey(item.blockTime) === month.value)));
const shownRows = computed(() => monthRows.value.filter(({ view }) => inFilter(view.category, filter.value)));

const reconciledCount = computed(() => shownRows.value.filter(r => r.view.category).length);
const allChecked = computed(() => shownRows.value.length > 0 && reconciledCount.value === shownRows.value.length);
const checkedText = computed(() => (allChecked.value
  ? tc('gerovault.history.checkedAll', reconciledCount.value, { count: reconciledCount.value })
  : t('gerovault.history.reconciled', { n: reconciledCount.value, total: shownRows.value.length })));

// The tiles: over the month shown, whatever the filter, so choosing "Policy" does not empty them.
const summary = computed(() => summarize(monthRows.value.map(r => r.entry)));
const excludedText = computed(() => tc('gerovault.history.summary.excluded', summary.value.excluded, { count: summary.value.excluded }));
const tiles = computed(() => {
  const s = summary.value;
  const parts = (...words: string[]): string => words.filter(Boolean).join(' · ');
  const andAssets = (n: number): string => (n > 0 ? tc('gerovault.history.summary.andAssets', n, { count: n }) : '');
  return [
    {
      id: 'in',
      label: t('gerovault.history.summary.in'),
      value: adaAmount(s.in.lovelace, t, s.in.lovelace > 0n ? '+' : ''),
      tone: s.in.lovelace > 0n ? 'delta-up' : '',
      caption: parts(andAssets(s.in.assets), tc('gerovault.history.summary.deposits', s.in.count, { count: s.in.count })),
    },
    {
      id: 'out',
      label: t('gerovault.history.summary.out'),
      value: adaAmount(s.out.lovelace, t, s.out.lovelace > 0n ? '−' : ''),
      tone: s.out.lovelace > 0n ? 'delta-down' : '',
      caption: parts(andAssets(s.out.assets), tc('gerovault.history.summary.payments', s.out.count, { count: s.out.count })),
    },
    {
      id: 'fees',
      label: t('gerovault.history.summary.fees'),
      value: adaAmount(s.fees.lovelace, t),
      tone: '',
      caption: tc('gerovault.history.summary.proposals', s.fees.count, { count: s.fees.count }),
    },
    {
      id: 'rewards',
      label: t('gerovault.history.summary.rewards'),
      value: adaAmount(s.rewards.lovelace, t, s.rewards.lovelace > 0n ? '+' : ''),
      tone: s.rewards.lovelace > 0n ? 'delta-up' : '',
      caption: tc('gerovault.history.summary.withdrawals', s.rewards.count, { count: s.rewards.count }),
    },
  ];
});

// Rows by day, newest first as the reader lists them.
const groups = computed(() => groupByDay(shownRows.value, row => row.item.blockTime, nowMs.value));
const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const dayNameYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
function dayLabel(group: DayGroup<Row>): string {
  if (group.key === '') return t('gerovault.detail.history.pending');
  const [y, m, d] = group.key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const written = (y === new Date(nowMs.value).getFullYear() ? dayName : dayNameYear).format(date);
  if (group.relative === 'today') return `${t('miniGero.today')} · ${written}`;
  if (group.relative === 'yesterday') return `${t('miniGero.yesterday')} · ${written}`;
  return written;
}
function netText(group: DayGroup<Row>): string {
  const net = dayNet(group.rows.map(r => r.entry));
  return [net.out > 0n ? adaAmount(net.out, t, '−') : '', net.in > 0n ? adaAmount(net.in, t, '+') : ''].filter(Boolean).join(' · ');
}

const statusOf = (item: VaultHistoryEntry) => historyStatus(item.blockHeight, props.tipHeight);

function signedCountText(proposal: HistoryProposal): string {
  return props.ownerCount > 0 ? t('gerovault.history.signedOf', { n: proposal.signed.length, total: props.ownerCount }) : '';
}
const signedByText = (proposal: HistoryProposal): string => t('gerovault.history.signedByNames', { names: proposal.signed.map(props.ownerName).join(', ') });

const proposalTo = (proposalId: string) => ({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: props.vaultId, proposalId } });

// Names and pictures of the tokens in the rows shown and in the open transaction (the vault's
// assets are not the wallet's, so the wallet's stores do not know them).
const openRow = computed(() => rows.value.find(r => r.isOpen));
const units = computed(() => {
  const wanted = new Set<string>();
  for (const { entry } of shownRows.value) {
    for (const token of entry?.amount?.tokens ?? []) wanted.add(flowUnit(token));
  }
  const open = openRow.value?.entry;
  for (const io of open ? [...open.inputs, ...open.outputs] : []) {
    for (const token of io.value?.tokens ?? []) wanted.add(flowUnit(token));
  }
  return [...wanted];
});
const { meta } = useVaultAssetMeta(() => units.value);

function tokenLabel(token: { readonly policyId: string; readonly assetNameHex: string }): string {
  return meta.value.get(flowUnit(token))?.name || tokenName(token) || t('gerovault.spend.tokenNameless');
}
/** The first three tokens of a row's amount, for the stack of icons beside "+N assets". */
function stackOf(entry: LedgerEntry): { unit: string; name: string; image?: string }[] {
  return (entry.amount?.tokens ?? []).slice(0, 3).map(token => {
    const unit = flowUnit(token);
    return { unit, name: tokenLabel(token), image: meta.value.get(unit)?.image };
  });
}
const flowTokenInfo = (unit: string): FlowTokenInfo => {
  const known = meta.value.get(unit);
  return {
    name: known?.name || tokenName({ assetNameHex: unit.slice(56) }) || t('gerovault.spend.tokenNameless'),
    img: known?.image,
    decimals: known?.decimals ?? 0,
  };
};

// The open transaction as the flow diagram draws it, with what each box is called.
const flow = computed(() => {
  const entry = openRow.value?.entry;
  if (!entry) return null;
  const model = ledgerFlow(entry);
  if (model.inputs.length === 0 || model.outputs.length === 0) return null;
  const { labels, subLabels, walletAddresses } = ledgerFlowLabels(entry, model, props.names, t, tc);
  const legend = [
    { id: 'vault', label: t('gerovault.history.flow.thisVault'), color: 'var(--g-accent)' },
    { id: 'other', label: t('gerovault.history.flow.someoneElse'), color: 'var(--g-text-3)' },
    ...(walletAddresses.length > 0 ? [{ id: 'wallet', label: t('gerovault.history.flow.yourWallet'), color: 'var(--g-success)' }] : []),
    { id: 'fee', label: t('gerovault.history.fee'), color: 'var(--g-warning)' },
    ...(uncheckedInputs(entry) > 0 ? [{ id: 'unchecked', label: t('transactions.flow.unchecked'), color: 'var(--g-text-3)' }] : []),
  ];
  return { model, labels, subLabels, accents: Object.fromEntries(walletAddresses.map(address => [address, 'var(--g-success)'])), legend };
});

/** At most this many tokens get a pill of their own; the rest are counted. */
const CHANGE_PILL_LIMIT = 6;
const change = computed(() => {
  const entry = openRow.value?.entry;
  const moved = entry ? balanceChange(entry) : undefined;
  if (!entry || !moved) return null;
  type Pill = { key: string; text: string; tone: 'success' | 'error' | 'neutral' };
  const pills: Pill[] = [];
  if (moved.lovelace !== 0n) {
    const up = moved.lovelace > 0n;
    pills.push({ key: 'ada', text: t('gerovault.spend.ada', { amount: `${up ? '+' : '−'}${adaText(up ? moved.lovelace : -moved.lovelace)}` }), tone: up ? 'success' : 'error' });
  }
  for (const token of moved.tokens.slice(0, CHANGE_PILL_LIMIT)) {
    const up = token.quantity > 0n;
    const quantity = up ? token.quantity : -token.quantity;
    const decimals = meta.value.get(flowUnit(token))?.decimals ?? 0;
    const name = tokenLabel(token);
    // An NFT (one unit, no decimals) is its name alone.
    const text = quantity === 1n && decimals === 0 ? name : t('gerovault.spend.tokenAmount', { quantity: exactQuantityText(quantity, decimals), name });
    pills.push({ key: flowUnit(token), text: `${up ? '+' : '−'}${text}`, tone: up ? 'success' : 'error' });
  }
  if (moved.tokens.length > CHANGE_PILL_LIMIT) {
    const rest = moved.tokens.length - CHANGE_PILL_LIMIT;
    pills.push({ key: 'more', text: t('transactions.moreTokens', { count: rest }), tone: 'neutral' });
  }
  // "1.28 sent + 0.19 fee", only when those two are exactly what left.
  const sent = entry.kind === 'sent' && entry.feeFromVault && entry.amount ? entry.amount.lovelace : null;
  const breakdown = sent !== null && sent > 0n && -moved.lovelace === sent + entry.fee
    ? t('gerovault.history.change.breakdown', { sent: adaText(sent), fee: adaText(entry.fee) })
    : '';
  return { pills, breakdown };
});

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

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const formatClock = (unixSeconds: number): string => clock.format(new Date(unixSeconds * 1000));
const formatFull = (unixSeconds: number): string => full.format(new Date(unixSeconds * 1000));

// Every address and amount in full: closed again when another row opens.
const exactOpen = ref(false);
watch(() => props.open, () => { exactOpen.value = false; });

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
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
  /* The layout follows the room the list has, not the window (the drawer takes its share, and the
     side panel is about 400px wide). */
  container-type: inline-size;
}
.vault-history h2,
.vault-history h3,
.vault-history h4,
.vault-history p {
  margin: 0;
}
.vault-history__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  /* The toolbar's height, so the heading does not move when the toolbar arrives. */
  min-height: var(--g-row-h-table);
}
.vault-history__heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.vault-history__view {
  margin-left: var(--g-s-3);
}
.vault-history__head,
.vault-history__checked {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
}
.vault-history__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2);
}
.vault-history__month {
  flex: 0 0 200px;
}
/* A control, so a solid fill (no glass). */
.vault-history__filters {
  display: inline-flex;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.vault-history__filter {
  padding: var(--g-s-1) var(--g-s-3);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}
.vault-history__filter--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}

/* The month's tiles. */
.vault-history__summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--g-s-3);
}
.vault-history__tile {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-card);
}
.vault-history__tile-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vault-history__loading {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.vault-history__tile-skeleton {
  height: 84px;
  border-radius: var(--g-r-card);
}
.vault-history__row-skeleton {
  height: 64px;
  border-radius: var(--g-r-control);
}

/* Days and rows. */
.vault-history__days {
  display: flex;
  flex-direction: column;
}
.vault-history__day {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-4) var(--g-s-1) var(--g-s-2);
  border-bottom: 1px solid var(--g-hairline-1);
}
.vault-history__group:first-child .vault-history__day {
  padding-top: 0;
}
.vault-history__day-name {
  color: var(--g-text-1);
  font-weight: 500;
}
.vault-history__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.vault-history__row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto var(--g-s-5);
  align-items: center;
  gap: var(--g-s-3);
  width: 100%;
  padding: var(--g-s-3) var(--g-s-2);
  border: 0;
  border-radius: var(--g-r-control);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.vault-history__row:hover {
  background: var(--g-hairline-1);
}
/* A mark, so a solid tint (no glass). */
.vault-history__icon {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.vault-history__icon--out {
  background: var(--g-error-fill);
  border-color: var(--g-error-line);
  color: var(--g-error);
}
.vault-history__icon--in {
  background: var(--g-success-fill);
  border-color: var(--g-success-line);
  color: var(--g-success);
}
.vault-history__icon--policy {
  background: color-mix(in srgb, var(--g-info) 10%, transparent);
  border-color: color-mix(in srgb, var(--g-info) 25%, transparent);
  color: var(--g-info);
}
.vault-history__main {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-history__title {
  overflow: hidden;
  color: var(--g-text-1);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vault-history__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-2);
  min-width: 0;
}
.vault-history__metadata,
.vault-history__party-line {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vault-history__party {
  color: var(--g-text-2);
  font-weight: 500;
}
.vault-history__signers {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-2);
}
.vault-history__avatars {
  display: inline-flex;
}
.vault-history__avatar {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-inline-start: -5px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-success-line);
  background: var(--g-surface);
  color: var(--g-success);
  font-size: 10px;
  font-weight: 600;
}
.vault-history__avatar:first-child {
  margin-inline-start: 0;
}
.vault-history__amount {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--g-s-1);
  min-width: 0;
  text-align: end;
}
.vault-history__figure {
  color: var(--g-text-1);
  font-weight: 600;
  white-space: nowrap;
}
.vault-history__figure--muted {
  color: var(--g-text-2);
}
.vault-history__figure.delta-up {
  color: var(--g-success);
}
.vault-history__figure.delta-down {
  color: var(--g-error);
}
.vault-history__assets {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-2);
}
.vault-history__stack {
  display: inline-flex;
}
.vault-history__stack-icon {
  margin-inline-start: -6px;
}
.vault-history__stack-icon:first-child {
  margin-inline-start: 0;
}
.vault-history__chevron {
  color: var(--g-text-3);
}
.vault-history__dim {
  color: var(--g-text-3);
}

/* The open row: under the title, so the icon column stays a gutter. */
.vault-history__details {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  margin: var(--g-s-1) 0 var(--g-s-3) calc(40px + var(--g-s-3) + var(--g-s-2));
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
}
.vault-history__flow {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  min-width: 0;
}
.vault-history__flow-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2) var(--g-s-4);
}
.vault-history__flow-title {
  color: var(--g-text-1);
}
.vault-history__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1) var(--g-s-4);
  margin: 0;
  padding: 0;
  list-style: none;
}
.vault-history__legend li {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-2);
}
.vault-history__swatch {
  width: 10px;
  height: 10px;
  border-radius: var(--g-r-chip);
  background: var(--swatch-c);
}
.vault-history__swatch--dashed {
  background: transparent;
  border: 1px dashed var(--swatch-c);
}
.vault-history__change {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2) var(--g-s-3);
  padding: var(--g-s-3) var(--g-s-4);
  border-radius: var(--g-r-control);
}
.vault-history__change-title {
  color: var(--g-text-1);
  font-weight: 500;
}
.vault-history__pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  min-width: 0;
}
.vault-history__pills > * {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.vault-history__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--g-s-4);
  margin: 0;
}
.vault-history__fact {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-history__fact dd {
  margin: 0;
  min-width: 0;
}
.vault-history__fact-main {
  color: var(--g-text-1);
}
.vault-history__tx,
.vault-history__settlement {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-1);
}
.vault-history__settlement {
  align-items: center;
}
.vault-history__link {
  color: var(--g-accent);
  text-decoration: none;
}
.vault-history__link:hover {
  text-decoration: underline;
}
.vault-history__exact-toggle,
.vault-history__more {
  align-self: flex-start;
}
.vault-history__exact {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  min-width: 0;
}
.vault-history__flows {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: var(--g-s-4);
}
.vault-history__io {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
}
.vault-history__io:only-child {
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

@container (max-width: 900px) {
  .vault-history__summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
/* Side-panel width: compact rows, the open row across the full width, facts stacked. The diagram
   turns compact by itself below its own width. */
@container (max-width: 560px) {
  .vault-history__toolbar,
  .vault-history__month {
    flex: 1 1 100%;
  }
  .vault-history__row {
    grid-template-columns: 32px minmax(0, 1fr) auto var(--g-s-4);
    gap: var(--g-s-2);
    padding: var(--g-s-2) 0;
  }
  .vault-history__icon {
    width: 32px;
    height: 32px;
  }
  .vault-history__signers,
  .vault-history__no-funds,
  .vault-history__stack {
    display: none;
  }
  .vault-history__details {
    margin-inline-start: 0;
    padding: var(--g-s-3);
  }
  .vault-history__facts,
  .vault-history__flows {
    grid-template-columns: minmax(0, 1fr);
  }
  .vault-history__tile {
    padding: var(--g-s-2) var(--g-s-3);
  }
}
.vault-history__dust {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.vault-history__dust .g-mono { flex: 1 1 20rem; min-width: 0; }
.vault-history__dust > span:last-child { flex-basis: 100%; color: var(--g-text-2); }
</style>
