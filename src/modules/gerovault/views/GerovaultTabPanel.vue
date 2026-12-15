<template>
  <!-- The tabs that load their own data (the room, the stake account) stay alive while this vault's
       page does, so moving between tabs shows what was read and refreshes quietly (each panel pauses
       its timers while hidden). Another vault starts fresh. Staking: the stake account and its
       proposals (GV-31); Governance: the vote delegate (GV-92); Proposals: the inbox, the cards beside
       it, and a proposal's dialog; Overview: the vault's home (its widgets read the same); Assets: holdings and
       their metadata (GV-97). No comment
       inside KeepAlive: it takes one component child. -->
  <KeepAlive :key="record?.vaultId" :max="5">
    <VaultHomePanel
      v-if="showHome"
      :record="record"
      :facts="facts"
      :checks="view.checks.value"
      :wallet-id="walletId"
      :utxos="view.chain.utxos.value"
      :utxos-known="view.chain.balanceState.value === 'ready'"
      :balance-lovelace="view.chain.balance.value?.lovelace"
      :balance="view.chain.balance.value"
      :history="view.chain.history.value"
      :ledger="view.ledger.entries.value"
      :reading="view.ledger.reading.value"
      :proposals-by-tx="view.proposalsByTx.value"
      :names="historyNames"
      :backup-status="backupStatus"
    />
    <VaultAssetsPanel
      v-else-if="showAssets"
      :state="view.chain.balanceState.value"
      :balance="view.chain.balance.value"
      :details-visible="detailsVisible"
      @retry="view.chain.refresh()"
    />
    <VaultStakingPanel
      v-else-if="showStaking"
      :vault-id="record.vaultId"
      :balance-lovelace="view.chain.balance.value?.lovelace"
    />
    <VaultGovernancePanel
      v-else-if="showGovernance"
      :vault-id="record.vaultId"
    />
    <ProposalsTab
      v-else-if="showProposals"
      :record="record"
      :wallet-id="walletId"
      :utxos="view.chain.utxos.value"
      :utxos-known="view.chain.balanceState.value === 'ready'"
    />
  </KeepAlive>

  <!-- Owners & policy: the dated backup path's countdown (GV-70), who holds a key, how many must
       sign, and what this device checked. -->
  <VaultBackupCountdown
    v-if="tab === 'policy' && record && facts && backupStatus"
    :record="record"
    :facts="facts"
    :status="backupStatus"
    :details-visible="detailsVisible"
    @claim="claimOpen = true"
  />
  <VaultBackupClaimDialog
    v-if="claimOpen && record && walletId !== undefined"
    :is-open="claimOpen"
    :record="record"
    :wallet-id="walletId"
    @close="claimOpen = false"
  />
  <VaultPolicyPanel
    v-if="tab === 'policy' && record && facts"
    :record="record"
    :facts="facts"
    :checks="view?.checks.value ?? []"
    :details-visible="detailsVisible"
  />
  <!-- The shared address book (GV-33): names the owners give addresses, beside the owners and threshold. -->
  <VaultAddressBookCard
    v-if="tab === 'policy' && record && facts && walletId !== undefined && record.status === 'accepted'"
    :key="`book-${record.vaultId}`"
    :wallet-id="walletId"
    :vault-id="record.vaultId"
    :participants="facts.participants"
  />

  <!-- History › Tax: Nexus's tax data for the vault (`?view=tax`). -->
  <VaultTaxPanel
    v-else-if="tab === 'history' && record && view && historyView === 'tax'"
    :key="`${walletId}:${record.vaultId}`"
    :record="record"
    :others="taxOthers"
    :ledger="view.ledger.entries.value"
    :proposals="view.proposalsByTx.value"
    :notes="view.notesByTx.value"
    :wallet-id="walletId"
    :owner-name="ownerName"
    :can-add-note="view.canAddNote.value"
    @note-added="view.reloadNotes()"
    @view="setHistoryView"
  />
  <!-- History: transactions that touched the vault address, from the chain reader. -->
  <VaultHistoryList
    v-else-if="tab === 'history' && record && view"
    :state="view.chain.historyState.value"
    :entries="view.chain.history.value"
    :more="view.chain.historyMore.value"
    :loading-more="view.chain.loadingMore.value"
    :network="record.network"
    :vault-id="record.vaultId"
    :ledger="view.ledger.entries.value"
    :reading="view.ledger.reading.value"
    :proposals="view.proposalsByTx.value"
    :notes="view.notesByTx.value"
    :wallet-id="walletId"
    :can-add-note="view.canAddNote.value"
    :names="historyNames"
    :owner-name="ownerName"
    :owner-count="facts?.participants.length ?? 0"
    :open="openTx"
    :details-visible="detailsVisible"
    :tip-height="tipHeight"
    :view-switch="taxViewOpen"
    @view="setHistoryView"
    @retry="view.chain.refresh()"
    @more="view.chain.loadMoreHistory()"
    @open="openHistoryRow"
    @export="exportOpen = true"
    @activity="activityOpen = true"
    @note-added="view.reloadNotes()"
  />
  <VaultActivityDialog
    v-if="activityOpen && record && walletId !== undefined"
    :is-open="activityOpen"
    :wallet-id="walletId"
    :vault-id="record.vaultId"
    :owner-name="ownerName"
    @close="activityOpen = false"
  />
  <VaultExportDialog
    v-if="exportOpen && record && view"
    :key="`export:${walletId}:${record.vaultId}`"
    :is-open="exportOpen"
    :vault-id="record.vaultId"
    :vault-name="record.name"
    :network="record.network"
    :history="view.chain.history.value"
    :entries="view.ledger.entries.value"
    :proposals="view.proposalsByTx.value"
    :notes="view.notesByTx.value"
    :more="view.chain.historyMore.value"
    :load-all="loadAllHistory"
    :owner-name="ownerName"
    :participants="facts?.participants ?? []"
    :tip-height="tipHeight"
    @close="exportOpen = false"
  />

  <!-- Settings (GV-35): names, notifications, the recovery package, when a payment counts. -->
  <VaultSettingsTab
    v-else-if="tab === 'settings' && record && walletId !== undefined"
    :record="record"
    :wallet-id="walletId"
    :balance="view?.chain.balanceState.value === 'ready' ? view.chain.balance.value : undefined"
    @saved="view?.reload()"
  />


  <!-- A candidate vault has no proposals yet; and without a vault, an empty state. -->
  <section v-if="!showsSomething" class="glass-panel" data-test="vault-tab-empty">
    <EmptyState :icon="TAB_EMPTY[tab].icon" :message="$t(TAB_EMPTY[tab].messageKey)" />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { walletStore } from '@/stores/walletStore';
import { ownLabelOf, participantName } from '@/modules/gerovault/spend/display';
import { gerovaultTabOf, type GerovaultTab } from '@/modules/gerovault/gerovaultRoutes';
import { useVaultView } from '@/modules/gerovault/detail/vaultView';
import { useGerovaultStore } from '@/modules/gerovault/detail/context';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { HistoryNames } from '@/modules/gerovault/history/historyDisplay';
import { vaultBaseAddress } from '@/modules/gerovault/spend/vaultSpendContext';
import VaultHistoryList from '@/modules/gerovault/detail/components/VaultHistoryList.vue';
import VaultExportDialog from '@/modules/gerovault/history/VaultExportDialog.vue';
import VaultActivityDialog from '@/modules/gerovault/history/VaultActivityDialog.vue';
import VaultTaxPanel from '@/modules/gerovault/tax/VaultTaxPanel.vue';
import type { HistoryView } from '@/modules/tax/HistoryViewSwitch.vue';
import { otherTaxVaults, type TaxVault } from '@/modules/gerovault/tax/taxVaults';
import { networkStore } from '@/stores/networkStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import VaultPolicyPanel from '@/modules/gerovault/detail/components/VaultPolicyPanel.vue';
import VaultAddressBookCard from '@/modules/gerovault/addressBook/VaultAddressBookCard.vue';
import VaultBackupCountdown from '@/modules/gerovault/backup/VaultBackupCountdown.vue';
import VaultBackupClaimDialog from '@/modules/gerovault/backup/VaultBackupClaimDialog.vue';
import { vaultBackupStatus } from '@/modules/gerovault/backup/backupCountdown';
import ProposalsTab from '@/modules/gerovault/proposals/ProposalsTab.vue';
import VaultSettingsTab from '@/modules/gerovault/settings/VaultSettingsTab.vue';
import VaultStakingPanel from '@/modules/gerovault/staking/VaultStakingPanel.vue';
import VaultHomePanel from '@/modules/gerovault/detail/components/VaultHomePanel.vue';
import VaultAssetsPanel from '@/modules/gerovault/assets/VaultAssetsPanel.vue';
import VaultGovernancePanel from '@/modules/gerovault/staking/VaultGovernancePanel.vue';

defineOptions({ name: 'GerovaultTabPanel' });

const TAB_EMPTY: Readonly<Record<GerovaultTab, { icon: string; messageKey: string }>> = {
  home: { icon: 'mdi-view-dashboard-outline', messageKey: 'gerovault.tabEmpty.home' },
  assets: { icon: 'mdi-wallet-outline', messageKey: 'gerovault.tabEmpty.assets' },
  proposals: { icon: 'mdi-file-sign', messageKey: 'gerovault.tabEmpty.proposals' },
  staking: { icon: 'mdi-sprout-outline', messageKey: 'gerovault.tabEmpty.staking' },
  governance: { icon: 'mdi-vote-outline', messageKey: 'gerovault.tabEmpty.governance' },
  policy: { icon: 'mdi-account-group-outline', messageKey: 'gerovault.tabEmpty.policy' },
  history: { icon: 'mdi-history', messageKey: 'gerovault.tabEmpty.history' },
  settings: { icon: 'mdi-cog-outline', messageKey: 'gerovault.tabEmpty.settings' },
};

const route = useRoute();
const router = useRouter();
const { t } = useTranslation();
const tab = computed<GerovaultTab>(() => gerovaultTabOf(typeof route.name === 'string' ? route.name : null) ?? 'proposals');

// The vault shell loads the record and the chain once and provides them here.
const view = useVaultView();
const record = computed(() => view?.record.value);
const facts = computed(() => view?.facts.value);
const walletId = computed(() => view?.walletId.value);
const showHome = computed(() => tab.value === 'home' && !!record.value && !!facts.value && !!view && walletId.value !== undefined && record.value.status === 'accepted');
/** Assets (GV-97): what the vault holds; a candidate's holdings show once it is accepted. */
const showAssets = computed(() => tab.value === 'assets' && !!record.value && !!view && record.value.status === 'accepted');
const showStaking = computed(() => tab.value === 'staking' && !!record.value && !!view && record.value.status === 'accepted');
const showGovernance = computed(() => tab.value === 'governance' && !!record.value && !!view && record.value.status === 'accepted');
/** Whether the tab shows anything: the empty state is for a tab that shows nothing, never beside a list. */
const showsSomething = computed(() => showHome.value || showAssets.value || showStaking.value || showGovernance.value || showProposals.value
  || (tab.value === 'policy' && !!record.value && !!facts.value)
  || (tab.value === 'history' && !!record.value && !!view)
  || (tab.value === 'settings' && !!record.value && walletId.value !== undefined));
const showProposals = computed(() => tab.value === 'proposals' && !!record.value && !!view && walletId.value !== undefined && record.value.status === 'accepted');
/** Worked out on every open, from the vault's own script (GV-70). */
const backupStatus = computed(() => (record.value ? vaultBackupStatus(record.value, Date.now()) : undefined));
/** A backup holder's claim (GV-71). */
const claimOpen = ref(false);

// Same screen key as the shell, so one toggle drives both.
const { visible: detailsVisible } = useDetailsLayer('gerovault.vault');

// History: the names a row uses for the vault itself and for the open wallet, and for who signed.
const historyNames = computed(() => {
  const wallet = (walletStore.loggedWallet as { name?: unknown } | null | undefined)?.name;
  return {
    vault: record.value?.name ? displayLabel(record.value.name) : t('gerovault.vault.title'),
    wallet: typeof wallet === 'string' && wallet.trim() !== '' ? wallet : t('gerovault.history.thisWallet'),
    ...migrationNames.value,
  };
});

// A migration (GV-32): the vaults that moved to this one, and the one this one moved to, by address.
const gerovaultStore = useGerovaultStore();
const migrationNames = ref<Pick<HistoryNames, 'migratedFrom' | 'migratedTo'>>({});
/** The other mainnet vaults of this wallet, which History › Tax can read together with this one. */
const taxOthers = ref<readonly TaxVault[]>([]);
watch([walletId, () => record.value?.vaultId, () => record.value?.closeOut?.toVaultId], async ([id, vaultId, to]) => {
  if (id === undefined || !vaultId) return;
  try {
    const vaults = await gerovaultStore.list(id);
    const nameOf = (v: VaultRecord): string => (v.name ? displayLabel(v.name) : t('gerovault.vault.title'));
    const addressOf = (v: VaultRecord): string => vaultBaseAddress(v.network, v.paymentScriptHash, v.stakeScriptHash).bech32;
    const from = new Map(vaults.filter(v => v.closeOut?.toVaultId === vaultId).map(v => [addressOf(v), nameOf(v)]));
    const target = to ? vaults.find(v => v.vaultId === to) : undefined;
    migrationNames.value = {
      ...(from.size > 0 ? { migratedFrom: from } : {}),
      ...(target ? { migratedTo: { address: addressOf(target), name: nameOf(target) } } : {}),
    };
    taxOthers.value = otherTaxVaults(vaults, vaultId, nameOf);
  } catch {
    migrationNames.value = {};
    taxOthers.value = [];
  }
}, { immediate: true });
function ownerName(credential: string): string {
  const participants = facts.value?.participants ?? [];
  const index = participants.findIndex(p => p.credential === credential);
  const fallback = t('gerovault.spend.signers.owner', { n: index + 1 });
  if (index < 0) return credential.slice(0, 8);
  const participant = participants[index];
  const own = ownLabelOf(record.value);
  const name = participantName(participant.self && participant.label === undefined && own !== undefined ? { label: own } : participant, fallback);
  return participant.self ? t('gerovault.spend.signers.you', { name }) : name;
}

// The ledger export (GV-45): every page of the history is read first, and every transaction on it.
const exportOpen = ref(false);
/** The activity log (GV-113). */
const activityOpen = ref(false);
const tipHeight = computed(() => {
  const n = (networkStore.tip as { blockNo?: unknown } | null)?.blockNo;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : null;
});
const EXPORT_MAX_PAGES = 50;
const EXPORT_READ_WAIT_MS = 30_000;
async function loadAllHistory(): Promise<void> {
  const v = view;
  if (!v) return;
  for (let page = 0; page < EXPORT_MAX_PAGES && v.chain.historyMore.value; page++) await v.chain.loadMoreHistory();
  const until = Date.now() + EXPORT_READ_WAIT_MS;
  while (v.ledger.reading.value.size > 0 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 250));
}

/**
 * Whether History offers the Tax view: an accepted vault, while `isTaxViewEnabled` is on (as the
 * account's Tax view). Until gero-backend's tax routes and Nexus's taxData add-on are live, the
 * switch would only ever lead to "unavailable".
 */
const taxViewOpen = computed(() => record.value?.status === 'accepted' && featureFlagsStore.isTaxViewEnabled());
/** History's view, as the route names it (`?view=tax`); the ledger otherwise, a deep link included while the Tax view is off. */
const historyView = computed<HistoryView>(() => (route.query['view'] === 'tax' && taxViewOpen.value ? 'tax' : 'ledger'));
function setHistoryView(next: HistoryView): void {
  const { view: _view, tx: _tx, ...rest } = route.query;
  void router.replace({ query: next === 'tax' ? { ...rest, view: 'tax' } : rest }).catch(() => undefined);
}

/** The transaction whose details are open, as the route names it (`?tx=`): the Last activity tile and a proposal link here. */
const openTx = computed(() => {
  const tx = route.query['tx'];
  return typeof tx === 'string' && /^[0-9a-f]{64}$/.test(tx) ? tx : null;
});
function openHistoryRow(txHash: string | null): void {
  const { tx: _closed, ...rest } = route.query;
  void router.replace({ query: txHash ? { ...rest, tx: txHash } : rest }).catch(() => undefined);
}
</script>
