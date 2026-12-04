<template>
  <div class="gerovault-page keyless-vault" data-test="keyless-vault">
    <header class="gerovault-page__header">
      <div class="gerovault-page__title">
        <GButton tier="tertiary" compact :to="{ name: GEROVAULT_OVERVIEW_ROUTE }">
          <v-icon size="small" start aria-hidden="true">mdi-chevron-left</v-icon>{{ $t('common.back') }}
        </GButton>
        <h1 class="t-title">{{ name }}</h1>
        <template v-if="ready">
          <span class="gvc-chip t-caption">{{ $t('gerovault.keyless.page.terms', { threshold: ready.context.threshold, owners: ready.context.owners.length }) }}</span>
          <span class="gvc-chip t-caption" data-test="keyless-vault-role">{{ $t(`gerovault.keyless.page.role.${ready.record.role}`) }}</span>
        </template>
      </div>
      <GButton v-if="ready?.record.role === 'proposer'" tier="primary" :disabled="!canRequest" data-test="keyless-new-request" @click="requestOpen = true">
        {{ $t('gerovault.keyless.page.newRequest') }}
      </GButton>
    </header>

    <div v-if="load.status === 'loading'" class="g-skeleton keyless-vault__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <section v-else-if="!ready" class="glass-panel" data-test="keyless-vault-unavailable">
      <EmptyState icon="mdi-shield-lock-outline" :message="$t('gerovault.keyless.page.unavailable')" />
    </section>

    <template v-else>
      <!-- What this device is to the vault, said before anything else (decision (i)). -->
      <GNote :icon="ready.record.role === 'viewer' ? 'mdi-eye-outline' : 'mdi-pencil-outline'" data-test="keyless-vault-banner">
        {{ $t(`gerovault.keyless.page.banner.${ready.record.role}`) }}
        <strong>{{ $t('gerovault.keyless.enforced') }}</strong>
      </GNote>
      <GNote v-if="!ready.record.verified" icon="mdi-shield-alert-outline" role="status" data-test="keyless-vault-unverified">
        {{ $t('gerovault.keyless.page.unverified') }}
      </GNote>

      <div class="keyless-vault__tabs" role="tablist" :aria-label="$t('gerovault.keyless.page.sections')">
        <button
          v-for="tab in TABS"
          :key="tab"
          type="button"
          role="tab"
          class="keyless-vault__tab t-body-sm"
          :class="{ 'keyless-vault__tab--on': active === tab }"
          :aria-selected="active === tab"
          :data-test="`keyless-tab-${tab}`"
          @click="active = tab"
        >
          {{ $t(`gerovault.keyless.page.tab.${tab}`) }}
        </button>
      </div>

      <!-- Overview: the vault's balance, its open requests and its last activity. -->
      <section v-if="active === 'overview'" class="keyless-vault__grid" role="tabpanel">
        <div class="glass-panel keyless-vault__stat">
          <span class="t-label">{{ $t('gerovault.keyless.page.balance') }}</span>
          <span class="t-display g-num" data-test="keyless-vault-balance">{{ chain.balance.value ? `${formatLovelaceAsAda(chain.balance.value.lovelace)} ADA` : '…' }}</span>
          <span v-if="chain.balance.value?.assets.length" class="t-caption gvc-muted">{{ $t('gerovault.keyless.page.tokens', { count: chain.balance.value.assets.length }) }}</span>
        </div>
        <div class="glass-panel keyless-vault__stat">
          <span class="t-label">{{ $t('gerovault.keyless.page.openRequests') }}</span>
          <span class="t-display g-num" data-test="keyless-vault-open">{{ openCount }}</span>
        </div>
        <div class="glass-panel keyless-vault__stat">
          <span class="t-label">{{ $t('gerovault.keyless.page.lastActivity') }}</span>
          <span class="t-body">{{ lastActivity }}</span>
        </div>
      </section>

      <!-- Requests: a viewer sees who acted and when, never contents; a proposer, its own requests. -->
      <section v-else-if="active === 'requests'" class="glass-panel keyless-vault__panel" role="tabpanel">
        <GNote v-if="listing && !listing.room.available" icon="mdi-information-outline" role="status" data-test="keyless-requests-unavailable">
          {{ $t(listing.room.reason === 'not_verified' ? 'gerovault.keyless.page.checkFirst' : 'gerovault.keyless.page.noRoom') }}
        </GNote>
        <template v-else-if="ready.record.role === 'viewer'">
          <p class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.page.viewerRequests') }}</p>
          <ul class="keyless-vault__rows">
            <li v-for="row in listing?.sealed ?? []" :key="row.proposalId" class="keyless-vault__row" :data-test="`keyless-sealed-${row.proposalId}`">
              <v-icon size="small" aria-hidden="true">{{ row.state === 'sent' ? 'mdi-check' : 'mdi-lock-outline' }}</v-icon>
              <span class="keyless-vault__row-text">
                <span class="t-body-sm">{{ requestBy(row) }}</span>
                <span class="t-caption gvc-muted">{{ signedBy(row) }}</span>
              </span>
              <span class="t-caption g-num">{{ $t('gerovault.keyless.page.signatures', { count: Math.min(row.signed.length, row.threshold), threshold: row.threshold }) }}</span>
              <span class="gvc-chip t-caption" :class="row.state === 'ready' || row.state === 'sent' ? 'gvc-chip--ok' : row.state === 'collecting' ? 'gvc-chip--wait' : ''">
                {{ $t(`gerovault.keyless.page.state.${row.state}`) }}
              </span>
            </li>
          </ul>
          <p v-if="!(listing?.sealed ?? []).length" class="t-body-sm gvc-muted" data-test="keyless-requests-empty">{{ $t('gerovault.keyless.page.noRequests') }}</p>
        </template>
        <template v-else>
          <p class="t-caption gvc-muted" data-test="keyless-requests-left">{{ $t('gerovault.keyless.page.openLeft', { left: Math.max(0, MAX_OPEN_PER_PROPOSER - openCount), max: MAX_OPEN_PER_PROPOSER }) }}</p>
          <ul class="keyless-vault__rows">
            <li v-for="p in listing?.proposals ?? []" :key="p.proposalId" class="keyless-vault__row" :data-test="`keyless-own-${p.proposalId}`">
              <v-icon size="small" aria-hidden="true">mdi-file-document-outline</v-icon>
              <span class="keyless-vault__row-text">
                <span class="t-body-sm">{{ p.memo ? displayLabel(p.memo) : $t('gerovault.keyless.page.untitled') }}</span>
                <span class="t-caption gvc-muted">{{ $t('gerovault.keyless.page.signatures', { count: p.signed.length, threshold: ready.context.threshold }) }}</span>
              </span>
              <span class="gvc-chip t-caption">{{ $t(p.cancelled ? 'gerovault.keyless.page.state.cancelled' : p.submitted ? 'gerovault.keyless.page.state.sent' : 'gerovault.keyless.page.state.collecting') }}</span>
              <GButton v-if="!p.cancelled && !p.submitted" tier="secondary" compact :disabled="busy" data-test="keyless-own-cancel" @click="cancelRequest(p.proposalId)">{{ $t('common.cancel') }}</GButton>
            </li>
          </ul>
          <p v-if="!(listing?.proposals ?? []).length" class="t-body-sm gvc-muted" data-test="keyless-requests-empty">{{ $t('gerovault.keyless.page.noOwnRequests') }}</p>
        </template>
        <GNote v-if="problem" tone="error" icon="mdi-alert-circle-outline" role="alert">{{ problem }}</GNote>
      </section>

      <!-- History: what the chain holds for the vault's address. -->
      <section v-else-if="active === 'history'" class="glass-panel keyless-vault__panel" role="tabpanel">
        <ul class="keyless-vault__rows">
          <li v-for="h in chain.history.value" :key="h.txHash" class="keyless-vault__row" data-test="keyless-history-row">
            <span class="g-mono t-caption">{{ shortHash(h.txHash) }}</span>
            <span class="t-caption gvc-muted">{{ h.blockTime ? new Date(h.blockTime * 1000).toLocaleString() : '…' }}</span>
          </li>
        </ul>
        <p v-if="chain.historyState.value === 'ready' && chain.history.value.length === 0" class="t-body-sm gvc-muted">{{ $t('gerovault.keyless.page.noHistory') }}</p>
        <GButton v-if="chain.historyMore.value" tier="tertiary" compact :loading="chain.loadingMore.value" @click="chain.loadMoreHistory()">{{ $t('gerovault.keyless.page.more') }}</GButton>
      </section>

      <!-- Policy: who signs, and how many. -->
      <section v-else class="glass-panel keyless-vault__panel" role="tabpanel">
        <p class="t-body">{{ $t('gerovault.keyless.page.policy', { threshold: ready.context.threshold, owners: ready.context.owners.length }) }}</p>
        <ul class="keyless-vault__rows">
          <li v-for="(owner, i) in owners" :key="owner.credential" class="keyless-vault__row" data-test="keyless-policy-owner">
            <v-icon size="small" aria-hidden="true">mdi-account-key-outline</v-icon>
            <span class="t-body-sm">{{ owner.label ? displayLabel(owner.label) : $t('gerovault.keyless.page.ownerN', { n: i + 1 }) }}</span>
          </li>
        </ul>
      </section>

      <p class="t-caption gvc-muted">{{ $t(`gerovault.keyless.page.foot.${ready.record.role}`) }}</p>

      <KeylessNewRequest
        v-if="requestOpen && chain.reader.value"
        :is-open="requestOpen"
        :context="ready.context"
        :vault-name="ready.record.name ?? ''"
        :utxos="chain.utxos.value"
        :tx-cbor="chain.reader.value.txCbor"
        :protocol-parameters="protocolParameters"
        :current-slot="currentSlot"
        :propose="propose"
        :cap-check="capCheck"
        :error-text="(e) => proposalErrorText(e, t)"
        @close="requestOpen = false"
        @sent="void refreshRequests()"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import { displayLabel } from '@/shared/gerovault';
import { MAX_OPEN_PER_PROPOSER } from '@/shared/gerovault/proposals/constants';
import { formatLovelaceAsAda } from '@/shared/utils/format';
import { useTranslation } from '@/shared/composables/useTranslation';
import { isBitcoinTip, networkStore } from '@/stores/networkStore';
import { GEROVAULT_OVERVIEW_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { useVaultChain } from '@/modules/gerovault/detail/useVaultChain';
import { depositBlockMessage } from '@/modules/gerovault/detail/useDepositGuard';
import { useVaultSpendCap } from '@/modules/gerovault/release/vaultSpendCap';
import { reviewBundle } from '@/modules/gerovault/spend/review';
import { useProposalClient, type ProposalListing, type SealedRequestView } from '@/modules/gerovault/proposals/proposalClient';
import { proposalErrorText } from '@/modules/gerovault/proposals/proposalModel';
import { useKeylessVault } from '@/modules/gerovault/keyless/useKeylessVault';
import KeylessNewRequest from '@/modules/gerovault/keyless/KeylessNewRequest.vue';

/**
 * A vault this wallet holds no key of (GV-153, approved canvas "Vault page on a viewer device",
 * "Requests tab on a viewer device", "New proposal on a proposer device"). A page of its own, with
 * no Send, Deposit or Sign: the vault's balance and History from the chain, its policy, and its
 * requests as this device may see them. A viewer sees who made each request and which owners acted,
 * never what it pays; a proposer sees its own requests and prepares new ones for the owners.
 */
const TABS = ['overview', 'requests', 'history', 'policy'] as const;
type Tab = (typeof TABS)[number];

const route = useRoute();
const { t } = useTranslation();
const vaultId = computed(() => String(route.params['vaultId'] ?? ''));
const { load, ready } = useKeylessVault(vaultId);
const client = useProposalClient();
const spendCap = useVaultSpendCap();
const active = ref<Tab>('overview');
const requestOpen = ref(false);
const busy = ref(false);
const problem = ref<string | null>(null);
const listing = shallowRef<ProposalListing | null>(null);

const name = computed(() => (ready.value?.record.name ? displayLabel(ready.value.record.name) : t('gerovault.keyless.page.untitledVault')));
const chainTarget = computed(() => (ready.value ? { network: ready.value.record.network, address: ready.value.context.baseAddress } : undefined));
const chain = useVaultChain(chainTarget);
const owners = computed(() => (ready.value ? ready.value.context.owners.map(c => ready.value!.context.participants.find(p => p.credential === c) ?? { credential: c, label: undefined }) : []));
const ownerLabel = (credential: string): string => {
  const p = ready.value?.context.participants.find(x => x.credential === credential);
  return p?.label ? displayLabel(p.label) : t('gerovault.keyless.page.anOwner');
};

const currentSlot = computed<number | null>(() => {
  const tip = networkStore.tip;
  if (!tip || isBitcoinTip(tip)) return null;
  const slot = Number(tip.slot);
  return Number.isSafeInteger(slot) && slot >= 0 ? slot : null;
});
const protocolParameters = computed(() => networkStore.epochParams ?? null);

const openCount = computed(() => {
  const l = listing.value;
  if (!l) return 0;
  if (ready.value?.record.role === 'viewer') return (l.sealed ?? []).filter(r => r.state === 'collecting' || r.state === 'ready').length;
  return l.proposals.filter(p => !p.cancelled && !p.submitted && p.status === 'open').length;
});
const canRequest = computed(() => listing.value?.room.available === true && openCount.value < MAX_OPEN_PER_PROPOSER && !!chain.reader.value);
const lastActivity = computed(() => {
  const h = chain.history.value[0];
  return h?.blockTime ? new Date(h.blockTime * 1000).toLocaleString() : t('gerovault.keyless.page.noHistory');
});

function requestBy(row: SealedRequestView): string {
  if (row.preparedBy) return t('gerovault.keyless.page.requestByProposer', { name: displayLabel(row.preparedBy.label) });
  return t('gerovault.keyless.page.requestBy', { name: ownerLabel(row.proposer ?? '') });
}
function signedBy(row: SealedRequestView): string {
  // A viewer never reads a request: it says so on every row.
  const names = row.signed.map(s => ownerLabel(s.credential)).join(', ');
  return names ? t('gerovault.keyless.page.signedBy', { names }) : t('gerovault.keyless.page.contentsOwners');
}
const shortHash = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

async function refreshRequests(): Promise<void> {
  const r = ready.value;
  if (!r) return;
  try {
    listing.value = await client.sync(r.walletId, r.record.vaultId);
  } catch (error) {
    problem.value = proposalErrorText(error, t);
  }
}

async function propose(input: { bundle: UnsignedTxBundle; memo: string; reference?: string }): Promise<unknown> {
  const r = ready.value;
  if (!r) throw new Error('not ready');
  return client.propose(r.walletId, r.record.vaultId, input);
}

/** The release cap (mainnet), as an owner's Send holds it. Null when the request may go. */
async function capCheck(bundle: UnsignedTxBundle): Promise<string | null> {
  const r = ready.value;
  if (!r || currentSlot.value === null) return null;
  const review = await reviewBundle(bundle, r.context, { currentSlot: currentSlot.value, knownVaults: [] });
  const capped = await spendCap.check(r.record, [review]);
  return capped ? depositBlockMessage(capped, t) : null;
}

async function cancelRequest(proposalId: string): Promise<void> {
  const r = ready.value;
  if (!r || busy.value) return;
  busy.value = true;
  problem.value = null;
  try {
    await client.cancel(r.walletId, r.record.vaultId, proposalId);
    await refreshRequests();
  } catch (error) {
    problem.value = proposalErrorText(error, t);
  } finally {
    busy.value = false;
  }
}

watch(() => ready.value?.record.vaultId, id => { if (id) void refreshRequests(); }, { immediate: true });
// The room is read again while the page is open: requests and signatures arrive from other devices.
const poll = setInterval(() => { void refreshRequests(); }, 60_000);
onBeforeUnmount(() => clearInterval(poll));
</script>

<style scoped>
.keyless-vault {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.keyless-vault p {
  margin: 0;
}
.keyless-vault__skeleton {
  height: 240px;
  border-radius: var(--g-r-card);
}
.keyless-vault__tabs {
  display: flex;
  gap: var(--g-s-4);
  border-bottom: 1px solid var(--g-hairline-1);
}
.keyless-vault__tab {
  padding: var(--g-s-2) var(--g-s-1);
  border: 0;
  background: none;
  color: var(--g-text-3);
  cursor: pointer;
}
.keyless-vault__tab--on {
  color: var(--g-accent);
  box-shadow: inset 0 -2px 0 var(--g-accent);
}
.keyless-vault__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--g-s-3);
}
.keyless-vault__stat {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.keyless-vault__panel {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.keyless-vault__rows {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.keyless-vault__row {
  display: grid;
  grid-template-columns: auto 1fr auto auto;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) 0;
  border-top: 1px solid var(--g-hairline-1);
}
.keyless-vault__row-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
</style>
